"""TM-154: the back office reads and changes menu categories on the real API
(docs/tamal/03-api-contract.md, the menu routes; the mock is apps/mock-api `routes_core.py`).

- `GET /v1/menu/categories` (+ `/{id}`) need `catalog.read`; read as the account, so row-level
  security keeps them to the caller's tenant and locations. Archived ones only with
  `include_inactive`.
- `POST` (`201`, `Idempotency-Key` replays the first answer), `PATCH` and `DELETE` (archive, `204`)
  need `catalog.write` on an account session (never a PIN), checked again against the membership in
  the database. A refusal (`403`) is logged as `menu_category.write_refused` with ids only.
- A `parent_id` is a category of the same tenant and never a loop: `422 parent_id`. Archiving (a
  `DELETE`, or `is_active: false`) a category with active items or active subcategories is
  `409 conflict` and changes nothing. A category made here is every location's, so it needs a scope
  over every location (the contract has no location on a category).
- `target_food_cost_pct` (#1236) is the category's food-cost target (null clears it); the dishes
  of the category use it unless they have their own.
- One audit row per change (`menu_category.created|updated|archived`); the same values again write
  none. A `version` that is not the category's answers `409 version_conflict`. The devices pull the
  change through the `sync_catalog` trigger of `menu_category`.
"""

import logging
from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from tamal_contracts import catalog as c
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, forbidden, not_found
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

log = logging.getLogger(__name__)
router = APIRouter()

TAG = "Menu"
CHECK_ES = "Revisa los datos e intenta de nuevo."
CHANGED_ES = "Esta categoría cambió desde que la viste. Revísala otra vez."
IN_USE_ES = (
    "Esta categoría todavía tiene productos o subcategorías activos. Archívalos o muévelos primero."
)
_NULLABLE = frozenset({"parent_id", "version", "target_food_cost_pct"})

_COLUMNS = "c.id, c.name, c.parent_id, c.sort_order, c.is_active, c.version, c.target_food_cost_pct"
_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    409: {
        "model": ErrorResponse,
        "description": "`version_conflict`, or `conflict`: active items or subcategories use it.",
    },
    422: {"model": ErrorResponse, "description": "`validation_error`: the catalog refuses it."},
}
_REFUSED_BY_CATALOG = (
    psycopg.errors.InvalidParameterValue,
    psycopg.errors.CheckViolation,
    psycopg.errors.InvalidTextRepresentation,
    psycopg.errors.NumericValueOutOfRange,
    psycopg.errors.ForeignKeyViolation,
)


def _read(s: Session, id: UUID) -> c.MenuCategory:
    row = s.conn.execute(
        f"select {_COLUMNS} from public.menu_category c where c.tenant_id = %s and c.id = %s",
        (s.caller.tenant_id, id),
    ).fetchone()
    if row is None:
        raise not_found("menu category")
    return c.MenuCategory(
        id=row[0],
        name=row[1],
        parent_id=row[2],
        sort_order=row[3],
        is_active=row[4],
        version=row[5],
        target_food_cost_pct=row[6],
    )


def _refused(s: Session, category: UUID | None) -> ApiError:
    log.warning(
        "menu_category.write_refused tenant=%s user=%s role=%s category=%s request=%s",
        s.caller.tenant_id,
        s.caller.user_id,
        s.caller.role.value,
        category,
        s.request_id,
    )
    return forbidden()


def _run(s: Session, category: UUID | None, call: Callable[[], Any]) -> Any:
    """A write in the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, category) from None
    except psycopg.errors.NoDataFound:
        raise not_found("menu category") from None
    except psycopg.errors.RestrictViolation:
        raise ApiError(
            409,
            ErrorCode.conflict,
            "The category still has active items or subcategories.",
            IN_USE_ES,
        ) from None
    except _REFUSED_BY_CATALOG as exc:
        field = (
            exc.diag.message_detail
            if isinstance(exc, psycopg.errors.InvalidParameterValue)
            else None
        )
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The catalog refuses this menu category.",
            CHECK_ES,
            details=[ErrorDetail(field=field, message="refused")] if field else [],
        ) from None


@router.get(
    "/menu/categories",
    tags=[TAG],
    summary="List menu categories",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def list_menu_categories(
    s: UserSession,
    include_inactive: Annotated[bool, Query(description="Also return archived rows.")] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.MenuCategory]:
    s.require(P.catalog_read)
    rows = s.conn.execute(
        f"select {_COLUMNS} from public.menu_category c"
        " where c.tenant_id = %s and c.id > %s and (%s or c.is_active) order by c.id limit %s",
        (s.caller.tenant_id, after(cursor), include_inactive, limit + 1),
    ).fetchall()
    found = [
        c.MenuCategory(
            id=r[0],
            name=r[1],
            parent_id=r[2],
            sort_order=r[3],
            is_active=r[4],
            version=r[5],
            target_food_cost_pct=r[6],
        )
        for r in rows
    ]
    return page(found, limit, lambda m: m.id)


@router.get(
    "/menu/categories/{id}",
    tags=[TAG],
    summary="Read a menu category",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def get_menu_category(id: UUID, s: UserSession) -> c.MenuCategory:
    s.require(P.catalog_read)
    return _read(s, id)


@router.post(
    "/menu/categories",
    tags=[TAG],
    status_code=201,
    summary="Create a menu category",
    response_model=c.MenuCategory,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def create_menu_category(
    body: c.MenuCategoryCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, None)

    def create() -> c.MenuCategory:
        row = _run(
            s,
            None,
            lambda: s.conn.execute(
                "select id from app.create_menu_category(%s, %s)",
                (Jsonb(body.model_dump(mode="json")), s.request_id),
            ).fetchone(),
        )
        return _read(s, row[0])

    return idempotent(s, idempotency_key, "POST /v1/menu/categories", body, create)


@router.patch(
    "/menu/categories/{id}",
    tags=[TAG],
    summary="Update a menu category",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def update_menu_category(id: UUID, body: c.MenuCategoryUpdate, s: UserSession) -> c.MenuCategory:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, id)
    fields = body.model_fields_set - {"version"}
    nulls = sorted(f for f in fields - _NULLABLE if getattr(body, f) is None)
    if nulls:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "These fields cannot be null.",
            CHECK_ES,
            details=[ErrorDetail(field=f, message="may not be null") for f in nulls],
        )
    changes = body.model_dump(mode="json", include=set(fields))
    row = _run(
        s,
        id,
        lambda: s.conn.execute(
            "select outcome, version from app.update_menu_category(%s, %s, %s, %s)",
            (id, Jsonb(changes), body.version, s.request_id),
        ).fetchone(),
    )
    if row[0] == "stale":
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            f"The menu category is at version {row[1]}.",
            CHANGED_ES,
        )
    return _read(s, id)


@router.delete(
    "/menu/categories/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a menu category",
    description="Hides it from now on. History that points at it is kept.",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def archive_menu_category(id: UUID, s: UserSession) -> Response:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, id)
    _run(
        s,
        id,
        lambda: s.conn.execute(
            "select changed from app.archive_menu_category(%s, %s)", (id, s.request_id)
        ).fetchone(),
    )
    return Response(status_code=204)
