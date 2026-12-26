"""The back office changes the menu on the real API (docs/tamal/03-api-contract.md, the menu routes
and section 5.1 `price_changed`; the mock is apps/mock-api `routes_core.py`). Reads: `menu_reads`.

- `PATCH /v1/menu/items/{id}` (#462 the marks, #463 every field) takes the contract's
  `MenuItemUpdate` and answers `MenuItem`. `POST /v1/menu/items` takes `MenuItemCreate` and answers
  `201` with the `MenuItem` (an `Idempotency-Key` replays the first answer). `DELETE
  /v1/menu/items/{id}` archives the item (`204`; it stays in the reports).
- Account session only, with `catalog.write` (owner, admin, manager), checked again against the
  membership in the database. Never a PIN session and never the WhatsApp agent's tools: any agent
  tool for the menu goes through `propose_change`. A refusal (`403`) is logged as a security event
  with ids only: `menu_item.mark_refused` (#470) for the marks, `menu_item.write_refused` otherwise.
- Scope: a field of the item itself (its name, category, marks, groups, archived) of an item every
  location sells needs a scope over every location; a location's own item needs that location. A
  location's price, tax rate, station and "sold out" need only that location: the body's
  `location_id`, else the item's own, else every location (a scope over all of them).
- Each change writes one audit row in the database itself, with the request id: `menu_item.marked`
  (a body that sets only the marks: `app.set_menu_item_marks`), `menu_item.updated` (only what
  changed), `menu_item.created` or `menu_item.archived`. The same values again change nothing and
  write none. A `version` that is not the item's answers `409 version_conflict`.
- A new price or tax rate starts today, the location's business date, and never changes past sales
  (the row in effect ends yesterday). A null clears `short_name`, `sku`, `station_id` or
  `min_weight_kg` (#477), `min_price` (#750), `target_food_cost_pct` (#1236) or `description`
  (#1544), and puts `tax_rate` back to the tenant's default; on any other field it is `422`
  (`allergens` is cleared with `[]`).
- The answer is the item as a device at `location_id` sees it (`menu_reads.read_item`), read as the
  account after the permission checks (#470). A location the caller cannot see is `404` "menu item",
  and the change rolls back.
"""

import logging
from collections.abc import Callable
from typing import Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from tamal_contracts import catalog as c
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, forbidden, not_found
from .menu_reads import read_item
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

log = logging.getLogger(__name__)
router = APIRouter()

TAG = "Menu"
MARKS = ("open_price", "sold_by_weight")
"""A body that sets only these (and `version`, `location_id`) goes to `app.set_menu_item_marks`."""
_ALSO_TAKEN = frozenset({"version", "location_id"})
NULLABLE = frozenset(
    {
        "short_name",
        "sku",
        "station_id",
        "tax_rate",
        "min_weight_kg",
        "min_price",
        "target_food_cost_pct",
        "description",
    }
)
"""The fields a null clears; on any other field a null is `422`."""

CHANGED_ES = "Este platillo cambió desde que lo viste. Revísalo otra vez."
CHECK_ES = "Revisa los datos e intenta de nuevo."

_REFUSED_BY_CATALOG = (
    psycopg.errors.InvalidParameterValue,  # 22023: the catalog refuses a value (DETAIL: the field)
    psycopg.errors.CheckViolation,  # 23514: a column's check (a blank name, a long SKU)
    psycopg.errors.InvalidTextRepresentation,  # 22P02
    psycopg.errors.NumericValueOutOfRange,  # 22003: a tax rate past numeric(5,4)
    psycopg.errors.ForeignKeyViolation,  # 23503
)
_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    409: {"model": ErrorResponse, "description": "`version_conflict`: it changed meanwhile."},
    422: {"model": ErrorResponse, "description": "`validation_error`: the catalog refuses it."},
}


def _null_fields(body: c.MenuItemUpdate) -> None:
    nulls = sorted(
        f for f in body.model_fields_set - _ALSO_TAKEN - NULLABLE if getattr(body, f) is None
    )
    if nulls:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "These fields cannot be null.",
            CHECK_ES,
            details=[ErrorDetail(field=f, message="may not be null") for f in nulls],
        )


def _refused(s: Session, item: UUID | None, event: str) -> ApiError:
    """#470: a refused change of the menu is a security event, logged with ids only (no names)."""
    log.warning(
        "%s tenant=%s user=%s role=%s item=%s request=%s",
        event,
        s.caller.tenant_id,
        s.caller.user_id,
        s.caller.role.value,
        item,
        s.request_id,
    )
    return forbidden()


def _invalid(exc: psycopg.Error) -> ApiError:
    field = (
        exc.diag.message_detail if isinstance(exc, psycopg.errors.InvalidParameterValue) else None
    )
    return _refusal(field)


def _refusal(field: str | None) -> ApiError:
    return ApiError(
        422,
        ErrorCode.validation_error,
        "The catalog refuses this menu item.",
        CHECK_ES,
        details=[ErrorDetail(field=field, message="refused")] if field else [],
    )


def _run(s: Session, item: UUID | None, event: str, what: str, call: Callable[[], Any]) -> Any:
    """A write in the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, item, event) from None
    except psycopg.errors.NoDataFound:
        raise not_found(what) from None
    except _REFUSED_BY_CATALOG as exc:
        raise _invalid(exc) from None


def _own_location_only(s: Session, item: UUID, location_id: UUID) -> None:
    """#488: a marks-only body with a `location_id` is `422 location_id` for an item of another
    location, as every other body is (`app.update_menu_item`), before anything is written. The item
    is read as the account (row-level security): one it cannot see is left to the function's
    `403`/`404`."""
    row = s.conn.execute(
        "select i.location_id, app.can_see_location(%s) from public.menu_item i"
        " where i.tenant_id = %s and i.id = %s and i.kind <> 'modifier'",
        (location_id, s.caller.tenant_id, item),
    ).fetchone()
    if row is not None and row[0] is not None and row[0] != location_id:
        if not row[1]:  # a location the caller cannot see is `404`, as for every other body
            raise not_found("menu item")
        raise _refusal("location_id")


def _stale(version: int) -> ApiError:
    return ApiError(
        409, ErrorCode.version_conflict, f"The menu item is at version {version}.", CHANGED_ES
    )


@router.patch(
    "/menu/items/{id}",
    tags=[TAG],
    summary="Update a menu item",
    description="A new `price` starts today and never changes past sales.",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def update_menu_item(id: UUID, body: c.MenuItemUpdate, s: UserSession) -> c.MenuItem:
    fields = body.model_fields_set - _ALSO_TAKEN
    marks_only = fields <= set(MARKS)
    event = "menu_item.mark_refused" if marks_only else "menu_item.write_refused"
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, id, event)
    _null_fields(body)
    if marks_only:  # #462: it writes the audit row `menu_item.marked` itself on a change
        if body.location_id is not None:
            _own_location_only(s, id, body.location_id)
        sql = "select outcome, version from app.set_menu_item_marks(%s, %s, %s, %s, %s)"
        args: tuple[Any, ...] = (id, body.open_price, body.sold_by_weight, body.version)
    else:  # #463: one audit row `menu_item.updated` with what changed
        sql = "select outcome, version from app.update_menu_item(%s, %s, %s, %s, %s)"
        changes = body.model_dump(mode="json", include=set(fields))
        args = (id, Jsonb(changes), body.location_id, body.version)
    row = _run(
        s,
        id,
        event,
        "menu item",
        lambda: s.conn.execute(sql, (*args, s.request_id)).fetchone(),
    )
    outcome, version = row
    if outcome == "stale":
        raise _stale(version)
    return read_item(s, id, body.location_id)


@router.post(
    "/menu/items",
    tags=[TAG],
    status_code=201,
    summary="Create a menu item",
    description="Only name, category and price are needed.",
    response_model=c.MenuItem,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def create_menu_item(
    body: c.MenuItemCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    """`location_id` null: an item every location sells, at the same price everywhere (a scope over
    every location); else that location's own item, priced there."""
    event = "menu_item.write_refused"
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, None, event)

    def create() -> c.MenuItem:
        data = body.model_dump(mode="json", exclude={"location_id"})
        row = _run(
            s,
            None,
            event,
            "location",
            lambda: s.conn.execute(
                "select id from app.create_menu_item(%s, %s, %s)",
                (Jsonb(data), body.location_id, s.request_id),
            ).fetchone(),
        )
        return read_item(s, row[0], body.location_id)

    return idempotent(s, idempotency_key, "POST /v1/menu/items", body, create)


@router.delete(
    "/menu/items/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a menu item",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_write),
)
def archive_menu_item(id: UUID, s: UserSession) -> Response:
    """Hidden from the devices from their next pull; kept for reports. Archiving it again changes
    nothing."""
    event = "menu_item.write_refused"
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, id, event)
    _run(
        s,
        id,
        event,
        "menu item",
        lambda: s.conn.execute(
            "select changed from app.archive_menu_item(%s, %s)", (id, s.request_id)
        ).fetchone(),
    )
    return Response(status_code=204)
