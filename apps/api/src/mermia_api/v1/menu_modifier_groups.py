"""TM-155: the back office reads and changes modifier groups on the real API
(docs/tamal/03-api-contract.md, the menu routes; the mock is apps/mock-api `routes_core.py`).

- `GET /v1/menu/modifier-groups` (+ `/{id}`) need `catalog.read`; read as the account, so row-level
  security keeps them to the caller's tenant. Archived ones only with `include_inactive`.
- `POST` (`201`, `Idempotency-Key` replays the first answer), `PATCH` and `DELETE` (archive, `204`)
  need `catalog.write` on an account session (never a PIN), checked again against the membership in
  the database. A refusal (`403`) is logged as `modifier_group.write_refused` with ids only. A group
  is the tenant's, so a writer needs a scope over every location.
- Options: no `id` creates, an `id` edits; an existing option a PATCH leaves out is archived, never
  deleted. `min_select <= max_select <= active options`, else `422`.
- `ingredient_effects` are stored in `modifier_option_effect` (each ingredient one of the tenant's,
  else `422 options`). They are costing data: the reads return them only to a caller with
  `costing.read`, and `[]` to the others (the POS snapshot always sends `[]`, `pos/documents.py`).
- A PATCH's `options` is the full list: an option sent without `ingredient_effects` loses its
  effects. Only roles with `costing.read` see them, and today every role with `catalog.write` has it
  (`tests/v1/test_menu_guards.py` pins that).
- Archiving (a `DELETE`, or `is_active: false`) a group that active menu items use is `409
  conflict` and changes nothing. Linking a group to items is `modifier_group_ids` of
  `/v1/menu/items`.
- One audit row per change (`modifier_group.created|updated|archived`); the same values again write
  none. A `version` that is not the group's answers `409 version_conflict`. The devices pull the
  change through the `sync_catalog` triggers that already exist on the three tables.
"""

import logging
from collections import defaultdict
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
CHANGED_ES = "Este grupo de modificadores cambió desde que lo viste. Revísalo otra vez."
IN_USE_ES = "Este grupo todavía lo usan productos activos. Quítalo de esos productos primero."

_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    409: {
        "model": ErrorResponse,
        "description": "`version_conflict`, or `conflict`: active menu items use it.",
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


def _load(s: Session, where: str, args: tuple[Any, ...]) -> list[c.ModifierGroup]:
    """Groups matching `where` (on `g`) with their options, as the account (row-level security)."""
    groups = s.conn.execute(
        "select g.id, g.name, g.min_select, g.max_select, g.is_active, g.version"
        f" from public.modifier_group g where g.tenant_id = %s and {where}",
        (s.caller.tenant_id, *args),
    ).fetchall()
    ids = [g[0] for g in groups]
    options = s.conn.execute(
        "select o.id, o.group_id, o.name, o.price_delta, o.sort_order, o.is_active, o.station_id"
        " from public.modifier_option o where o.tenant_id = %s and o.group_id = any(%s)"
        " order by o.sort_order, o.id",
        (s.caller.tenant_id, ids),
    ).fetchall()
    effects: dict[UUID, list[c.IngredientEffect]] = defaultdict(list)
    if P.costing_read in s.caller.permissions:  # costing data: a role without it sees none
        for r in s.conn.execute(
            "select e.option_id, e.ingredient_id, e.qty_delta from public.modifier_option_effect e"
            " where e.tenant_id = %s and e.option_id = any(%s) order by e.ingredient_id",
            (s.caller.tenant_id, [o[0] for o in options]),
        ).fetchall():
            effects[r[0]].append(c.IngredientEffect(ingredient_id=r[1], qty_delta=r[2]))
    by_group: dict[UUID, list[c.ModifierOption]] = defaultdict(list)
    for o in options:
        by_group[o[1]].append(
            c.ModifierOption(
                id=o[0],
                name=o[2],
                price_delta=o[3],
                sort_order=o[4],
                is_active=o[5],
                ingredient_effects=effects[o[0]],
                station_id=o[6],
            )
        )
    return [
        c.ModifierGroup(
            id=g[0],
            name=g[1],
            min_select=g[2],
            max_select=g[3],
            is_active=g[4],
            version=g[5],
            options=by_group[g[0]],
        )
        for g in groups
    ]


def _read(s: Session, id: UUID) -> c.ModifierGroup:
    found = _load(s, "g.id = %s", (id,))
    if not found:
        raise not_found("modifier group")
    return found[0]


def _refused(s: Session, group: UUID | None) -> ApiError:
    log.warning(
        "modifier_group.write_refused tenant=%s user=%s role=%s group=%s request=%s",
        s.caller.tenant_id,
        s.caller.user_id,
        s.caller.role.value,
        group,
        s.request_id,
    )
    return forbidden()


def _run(s: Session, group: UUID | None, call: Callable[[], Any]) -> Any:
    """A write in the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, group) from None
    except psycopg.errors.NoDataFound:
        raise not_found("modifier group") from None
    except psycopg.errors.RestrictViolation:
        raise ApiError(
            409, ErrorCode.conflict, "Active menu items still use the group.", IN_USE_ES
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
            "The catalog refuses this modifier group.",
            CHECK_ES,
            details=[ErrorDetail(field=field, message="refused")] if field else [],
        ) from None


@router.get(
    "/menu/modifier-groups",
    tags=[TAG],
    summary="List modifier groups",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def list_modifier_groups(
    s: UserSession,
    include_inactive: Annotated[bool, Query(description="Also return archived rows.")] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.ModifierGroup]:
    s.require(P.catalog_read)
    found = _load(
        s,
        "g.id > %s and (%s or g.is_active) order by g.id limit %s",
        (after(cursor), include_inactive, limit + 1),
    )
    return page(found, limit, lambda m: m.id)


@router.get(
    "/menu/modifier-groups/{id}",
    tags=[TAG],
    summary="Read a modifier group",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def get_modifier_group(id: UUID, s: UserSession) -> c.ModifierGroup:
    s.require(P.catalog_read)
    return _read(s, id)


@router.post(
    "/menu/modifier-groups",
    tags=[TAG],
    status_code=201,
    summary="Create a modifier group",
    response_model=c.ModifierGroup,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def create_modifier_group(
    body: c.ModifierGroupCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, None)

    def create() -> c.ModifierGroup:
        row = _run(
            s,
            None,
            lambda: s.conn.execute(
                "select id from app.create_modifier_group(%s, %s)",
                (Jsonb(body.model_dump(mode="json")), s.request_id),
            ).fetchone(),
        )
        return _read(s, row[0])

    return idempotent(s, idempotency_key, "POST /v1/menu/modifier-groups", body, create)


@router.patch(
    "/menu/modifier-groups/{id}",
    tags=[TAG],
    summary="Update a modifier group",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def update_modifier_group(id: UUID, body: c.ModifierGroupUpdate, s: UserSession) -> c.ModifierGroup:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, id)
    fields = body.model_fields_set - {"version"}
    nulls = sorted(f for f in fields if getattr(body, f) is None)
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
            "select outcome, version from app.update_modifier_group(%s, %s, %s, %s)",
            (id, Jsonb(changes), body.version, s.request_id),
        ).fetchone(),
    )
    if row[0] == "stale":
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            f"The modifier group is at version {row[1]}.",
            CHANGED_ES,
        )
    return _read(s, id)


@router.delete(
    "/menu/modifier-groups/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a modifier group",
    description="Hides it from now on. History that points at it is kept.",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def archive_modifier_group(id: UUID, s: UserSession) -> Response:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, id)
    _run(
        s,
        id,
        lambda: s.conn.execute(
            "select changed from app.archive_modifier_group(%s, %s)", (id, s.request_id)
        ).fetchone(),
    )
    return Response(status_code=204)
