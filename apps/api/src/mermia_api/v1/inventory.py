"""TM-179: the back office reads and changes ingredients and storage areas on the real API
(docs/tamal/03-api-contract.md, the inventory routes; the mock is apps/mock-api `routes_erp.py`).

- `GET /v1/ingredients` and `/v1/storage-areas` (+ `/{id}`) need `inventory.read`; read as the
  account, so row-level security keeps them to the caller's tenant and locations (a storage area
  and an ingredient's levels belong to a location). Archived ones only with `include_inactive`.
- An ingredient's `current_cost` needs `costing.read`: it comes from `app.price_of_record` (raw)
  or `app.recipe_cost` (prepared), whose tables row-level security empties for a role without it,
  so it is null for a kitchen login. `GET /v1/ingredients/{id}/price-history` needs `costing.read`.
- `POST` (`201`, `Idempotency-Key` replays the first answer), `PATCH` and `DELETE` (archive, `204`)
  need `inventory.write` on an account session (never a PIN), checked again against the membership
  in the database (`migrations/20261213090000_ingredient_writes.sql` has the rules). A refusal
  (`403`) is logged as `inventory.write_refused` with ids only.
- `unit_cost` (TM-184) becomes today's price, source `manual`; null or absent leaves the cost
  alone, and a prepared ingredient's is its recipe's (`422`).
- `purchase_units` are the ingredient's `unit_conversion` rows and the list sent replaces the old
  one; `levels` are its `ingredient_location` rows, one per location; `is_prepared` is not
  written here.
- In use is `409 conflict` and changes nothing: an ingredient a confirmed recipe in effect uses, a
  storage area that active ingredients are assigned to. A `version` that is not the row's answers
  `409 version_conflict`. One audit row per change; the same values again write none.
"""

import logging
from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from pydantic import BaseModel

from tamal_contracts import finance as f
from tamal_contracts import inventory as inv
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, forbidden, not_found
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

log = logging.getLogger(__name__)
router = APIRouter()

TAG = "Inventory"
CHECK_ES = "Revisa los datos e intenta de nuevo."
_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    409: {
        "model": ErrorResponse,
        "description": "`version_conflict`, or `conflict`: in use, or the area's name is taken.",
    },
    422: {"model": ErrorResponse, "description": "`validation_error`: the catalog refuses it."},
}
_REFUSED_BY_CATALOG = (
    psycopg.errors.InvalidParameterValue,  # 22023: the field is in DETAIL
    psycopg.errors.CheckViolation,
    psycopg.errors.InvalidTextRepresentation,
    psycopg.errors.NumericValueOutOfRange,
    psycopg.errors.ForeignKeyViolation,
)
IncludeInactive = Annotated[bool, Query(description="Also return archived rows.")]
_ARCHIVE = "Hides it from now on. History that points at it is kept."

# An ingredient with its purchase units and levels as JSON (decimals as text, so the wire keeps
# them exact) and its cost today: `app.price_of_record` for a raw one, its sub-recipe's cost per
# base unit (centavos to pesos) for a prepared one. Null for a role without `costing.read`.
_INGREDIENT = """
select i.id, i.name, i.category, i.base_unit::text, i.default_yield_pct, i.default_supplier_id,
  i.is_prepared, i.is_active, i.version,
  coalesce((select jsonb_agg(jsonb_build_object('name', u.from_unit,
      'qty_base', trim_scale(round(u.factor, 6))::text, 'is_default', u.is_default_purchase_unit)
      order by lower(u.from_unit))
    from public.unit_conversion u
    where u.tenant_id = i.tenant_id and u.ingredient_id = i.id
      and u.to_unit = i.base_unit::text), '[]'),
  coalesce((select jsonb_agg(jsonb_build_object('location_id', l.location_id,
      'storage_area_id', l.storage_area_id, 'min_qty', trim_scale(l.min_qty)::text,
      'max_qty', trim_scale(l.max_qty)::text, 'tolerance_pct', trim_scale(l.tolerance_pct)::text)
      order by l.location_id::text)
    from public.ingredient_location l
    where l.tenant_id = i.tenant_id and l.ingredient_id = i.id), '[]'),
  case when i.is_prepared then (
      select round(rc.cost / 100, 6)
      from (select app.recipe_of_record(null, i.id, app.business_today()) as rid) r,
        lateral app.recipe_cost(r.rid, app.business_today()) rc
      where r.rid is not null and rc.complete)
    else (select p.unit_price_net from app.price_of_record(i.id, app.business_today()) p)
  end, i.buys_with_iva
from public.ingredient i
"""

_AREA = """
select a.id, a.location_id, a.name, a.kind::text, a.sort_order, a.is_active, a.version
from public.storage_area a
"""


def _ingredient(r: tuple[Any, ...]) -> inv.Ingredient:
    return inv.Ingredient(
        id=r[0],
        name=r[1],
        category=r[2],
        base_unit=r[3],
        yield_pct=r[4],
        default_supplier_id=r[5],
        is_prepared=r[6],
        is_active=r[7],
        version=r[8],
        purchase_units=r[9],
        levels=r[10],
        current_cost=r[11],
        buys_with_iva=r[12],
    )


def _storage_area(r: tuple[Any, ...]) -> inv.StorageArea:
    return inv.StorageArea(
        id=r[0],
        location_id=r[1],
        name=r[2],
        kind=r[3],
        sort_order=r[4],
        is_active=r[5],
        version=r[6],
    )


def _load[T](
    s: Session, sql: str, make: Callable[[Any], T], alias: str, where: str, *args: Any
) -> list[T]:
    """`where` follows the tenant's filter; `alias` is the table's alias in `sql`."""
    q = f"{sql} where {alias}.tenant_id = %s and {where}"
    return [make(r) for r in s.conn.execute(q, (s.caller.tenant_id, *args)).fetchall()]


def _read_ingredient(s: Session, id: UUID) -> inv.Ingredient:
    found = _load(s, _INGREDIENT, _ingredient, "i", "i.id = %s", id)
    if not found:
        raise not_found("ingredient")
    return found[0]


def _read_area(s: Session, id: UUID) -> inv.StorageArea:
    found = _load(s, _AREA, _storage_area, "a", "a.id = %s", id)
    if not found:
        raise not_found("storage area")
    return found[0]


def _refused(s: Session, noun: str, id: UUID | None) -> ApiError:
    log.warning(
        "inventory.write_refused kind=%s tenant=%s user=%s role=%s id=%s request=%s",
        noun,
        s.caller.tenant_id,
        s.caller.user_id,
        s.caller.role.value,
        id,
        s.request_id,
    )
    return forbidden()


RECIPE_CYCLE_ES = (
    "Esta receta se contendría a sí misma, directa o por una sub-receta. Quita ese ingrediente."
)


def _is_cycle(message: str | None) -> bool:
    """`recipe_cycle` is app.upsert_recipe's; the others are the recipe_line trigger's backstop."""
    return bool(message) and ("cycle" in message or "use itself" in message)  # type: ignore[operator]


def _run(s: Session, noun: str, id: UUID | None, in_use_es: str, call: Callable[[], Any]) -> Any:
    """A write in the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, noun, id) from None
    except psycopg.errors.NoDataFound as exc:
        raise not_found(exc.diag.message_detail or noun) from None  # what it points at, if named
    except psycopg.errors.RestrictViolation as exc:
        raise ApiError(
            409,
            ErrorCode.conflict,
            f"The {noun} is in use.",
            exc.diag.message_hint or in_use_es,  # a rule with its own Spanish sentence says it
        ) from None
    except psycopg.errors.UniqueViolation as exc:
        if exc.diag.constraint_name != "storage_area_tenant_id_location_id_name_key":
            raise ApiError(
                409,
                ErrorCode.conflict,
                f"The {noun} already exists.",
                exc.diag.message_hint or CHECK_ES,
            ) from None
        raise ApiError(
            409,
            ErrorCode.conflict,
            "Another storage area of this location has this name.",
            "Ya hay un área con ese nombre en esta sucursal. Usa otro nombre.",
        ) from None
    except _REFUSED_BY_CATALOG as exc:
        if isinstance(exc, psycopg.errors.CheckViolation) and _is_cycle(exc.diag.message_primary):
            raise ApiError(
                422,
                ErrorCode.validation_error,
                "A recipe cannot contain itself, directly or through its sub-recipes.",
                RECIPE_CYCLE_ES,
                details=[ErrorDetail(field=exc.diag.message_detail, message="cycle")]
                if exc.diag.message_detail
                else [],
            ) from None
        ours = isinstance(exc, psycopg.errors.InvalidParameterValue)
        field = exc.diag.message_detail if ours else None
        raise ApiError(
            422,
            ErrorCode.validation_error,
            f"The catalog refuses this {noun}.",
            (ours and exc.diag.message_hint) or CHECK_ES,
            details=[ErrorDetail(field=field, message="refused")] if field else [],
        ) from None


def _no_nulls(body: BaseModel, nullable: frozenset[str]) -> set[str]:
    """The fields sent; a null on one that is not `nullable` is `422`."""
    fields = body.model_fields_set - {"version"}
    nulls = sorted(f for f in fields - nullable if getattr(body, f) is None)
    if nulls:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "These fields cannot be null.",
            CHECK_ES,
            details=[ErrorDetail(field=n, message="may not be null") for n in nulls],
        )
    return fields


def _create(
    s: Session,
    noun: str,
    sql: str,
    body: BaseModel,
    key: str | None,
    route: str,
    read: Callable[[Session, UUID], Any],
    in_use_es: str,
) -> JSONResponse:
    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, noun, None)

    def create() -> Any:
        row = _run(
            s,
            noun,
            None,
            in_use_es,
            lambda: s.conn.execute(
                f"select id from app.{sql}(%s, %s)",
                (Jsonb(body.model_dump(mode="json")), s.request_id),
            ).fetchone(),
        )
        return read(s, row[0])

    return idempotent(s, key, route, body, create)


def _update(
    s: Session,
    noun: str,
    sql: str,
    id: UUID,
    body: Any,
    nullable: frozenset[str],
    read: Callable[[Session, UUID], Any],
    in_use_es: str,
    changed_es: str,
    permission: P = P.inventory_write,
) -> Any:
    if permission not in s.caller.permissions:
        raise _refused(s, noun, id)
    fields = _no_nulls(body, nullable)
    changes = body.model_dump(mode="json", include=fields)
    row = _run(
        s,
        noun,
        id,
        in_use_es,
        lambda: s.conn.execute(
            f"select outcome, version from app.{sql}(%s, %s, %s, %s)",
            (id, Jsonb(changes), body.version, s.request_id),
        ).fetchone(),
    )
    if row[0] == "stale":
        raise ApiError(
            409, ErrorCode.version_conflict, f"The {noun} is at version {row[1]}.", changed_es
        )
    return read(s, id)


def _archive(s: Session, noun: str, sql: str, id: UUID, in_use_es: str) -> Response:
    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, noun, id)
    _run(
        s,
        noun,
        id,
        in_use_es,
        lambda: s.conn.execute(
            f"select changed from app.{sql}(%s, %s)", (id, s.request_id)
        ).fetchone(),
    )
    return Response(status_code=204)


# Ingredients ------------------------------------------------------------
INGREDIENT_IN_USE_ES = (
    "Este ingrediente lo usa una receta vigente. Cámbiala o quítalo de la receta primero."
)
INGREDIENT_CHANGED_ES = "Este ingrediente cambió desde que lo viste. Revísalo otra vez."
_INGREDIENT_NULLABLE = frozenset({"category", "default_supplier_id", "unit_cost"})


@router.get(
    "/ingredients",
    tags=[TAG],
    summary="List ingredients",
    description="`current_cost` only for a caller with `costing.read`.",
    **perm(P.inventory_read),
)
def list_ingredients(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.Ingredient]:
    s.require(P.inventory_read)
    found = _load(
        s,
        _INGREDIENT,
        _ingredient,
        "i",
        "i.id > %s and (%s or i.is_active) order by i.id limit %s",
        after(cursor),
        include_inactive,
        limit + 1,
    )
    return page(found, limit, lambda m: m.id)


@router.get(
    "/ingredients/{id}",
    tags=[TAG],
    summary="Read an ingredient",
    responses={404: _RESPONSES[404]},
    **perm(P.inventory_read),
)
def get_ingredient(id: UUID, s: UserSession) -> inv.Ingredient:
    s.require(P.inventory_read)
    return _read_ingredient(s, id)


@router.post(
    "/ingredients",
    tags=[TAG],
    status_code=201,
    summary="Create an ingredient",
    response_model=inv.Ingredient,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def create_ingredient(
    body: inv.IngredientCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s,
        "ingredient",
        "create_ingredient",
        body,
        idempotency_key,
        "POST /v1/ingredients",
        _read_ingredient,
        INGREDIENT_IN_USE_ES,
    )


@router.patch(
    "/ingredients/{id}",
    tags=[TAG],
    summary="Update an ingredient",
    description="`purchase_units` and `levels` replace the old lists; `unit_cost` becomes "
    "today's price.",
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def update_ingredient(id: UUID, body: inv.IngredientUpdate, s: UserSession) -> inv.Ingredient:
    got: inv.Ingredient = _update(
        s,
        "ingredient",
        "update_ingredient",
        id,
        body,
        _INGREDIENT_NULLABLE,
        _read_ingredient,
        INGREDIENT_IN_USE_ES,
        INGREDIENT_CHANGED_ES,
    )
    return got


@router.delete(
    "/ingredients/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive an ingredient",
    description=_ARCHIVE,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def archive_ingredient(id: UUID, s: UserSession) -> Response:
    return _archive(s, "ingredient", "archive_ingredient", id, INGREDIENT_IN_USE_ES)


@router.get(
    "/ingredients/{id}/price-history",
    tags=["Costing"],
    summary="Price history of an ingredient",
    description="Oldest first. A benchmark price is not a price paid and is left out.",
    responses={404: _RESPONSES[404]},
    **perm(P.costing_read),
)
def get_ingredient_price_history(
    id: UUID, s: UserSession, limit: Limit = 100, cursor: CursorParam = None
) -> Page[f.IngredientPricePoint]:
    s.require(P.costing_read)
    _read_ingredient(s, id)  # 404 for an ingredient that is not there or not the caller's
    rows = s.conn.execute(
        """
select h.id, h.effective_from, h.unit_price_net, h.source, h.change_pct,
  d.supplier_id, coalesce(sp.name, d.issuer_name), d.id
from (
  select p.id, p.tenant_id, p.source_ref, p.effective_from, p.created_at, p.unit_price_net,
    case p.source when 'cfdi' then 'cfdi' when 'nota' then 'photo' when 'sr_import' then 'import'
      else 'manual' end as source,
    case when lag(p.unit_price_net) over w > 0
        and abs(p.unit_price_net / lag(p.unit_price_net) over w - 1) < 9.9
      then round((p.unit_price_net / lag(p.unit_price_net) over w - 1) * 100, 4) end as change_pct
  from public.ingredient_price p
  where p.tenant_id = %(tenant)s and p.ingredient_id = %(id)s and p.source <> 'benchmark'
  window w as (order by p.effective_from, p.created_at, p.id)
) h
left join public.purchase_doc d on d.tenant_id = h.tenant_id
  and d.id = case when h.source_ref like 'purchase:%%' then substr(h.source_ref, 10)::uuid end
left join public.supplier sp on sp.tenant_id = d.tenant_id and sp.id = d.supplier_id
where %(after)s = '00000000-0000-0000-0000-000000000000'::uuid
  or (h.effective_from, h.created_at, h.id) > (
    select k.effective_from, k.created_at, k.id
    from public.ingredient_price k where k.id = %(after)s)
order by h.effective_from, h.created_at, h.id limit %(limit)s""",
        {"tenant": s.caller.tenant_id, "id": id, "after": after(cursor), "limit": limit + 1},
    ).fetchall()
    points = [
        (
            r[0],
            f.IngredientPricePoint(
                effective_from=r[1],
                unit_price=r[2],
                source=f.PriceSource(r[3]),
                change_pct=r[4],
                supplier_id=r[5],
                supplier_name=r[6],
                purchase_id=r[7],
            ),
        )
        for r in rows
    ]
    shown = page(points, limit, lambda p: p[0])
    return Page[f.IngredientPricePoint](
        items=[p[1] for p in shown.items], next_cursor=shown.next_cursor
    )


# Storage areas ------------------------------------------------------------
AREA_IN_USE_ES = "Esta área todavía tiene ingredientes asignados. Muévelos a otra área primero."
AREA_CHANGED_ES = "Esta área cambió desde que la viste. Revísala otra vez."


@router.get(
    "/storage-areas",
    tags=[TAG],
    summary="List storage areas",
    **perm(P.inventory_read),
)
def list_storage_areas(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.StorageArea]:
    s.require(P.inventory_read)
    found = _load(
        s,
        _AREA,
        _storage_area,
        "a",
        "a.id > %s and (%s or a.is_active) order by a.id limit %s",
        after(cursor),
        include_inactive,
        limit + 1,
    )
    return page(found, limit, lambda m: m.id)


@router.get(
    "/storage-areas/{id}",
    tags=[TAG],
    summary="Read a storage area",
    responses={404: _RESPONSES[404]},
    **perm(P.inventory_read),
)
def get_storage_area(id: UUID, s: UserSession) -> inv.StorageArea:
    s.require(P.inventory_read)
    return _read_area(s, id)


@router.post(
    "/storage-areas",
    tags=[TAG],
    status_code=201,
    summary="Create a storage area",
    response_model=inv.StorageArea,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def create_storage_area(
    body: inv.StorageAreaCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s,
        "storage area",
        "create_storage_area",
        body,
        idempotency_key,
        "POST /v1/storage-areas",
        _read_area,
        AREA_IN_USE_ES,
    )


@router.patch(
    "/storage-areas/{id}",
    tags=[TAG],
    summary="Update a storage area",
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def update_storage_area(id: UUID, body: inv.StorageAreaUpdate, s: UserSession) -> inv.StorageArea:
    got: inv.StorageArea = _update(
        s,
        "storage area",
        "update_storage_area",
        id,
        body,
        frozenset(),
        _read_area,
        AREA_IN_USE_ES,
        AREA_CHANGED_ES,
    )
    return got


@router.delete(
    "/storage-areas/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a storage area",
    description=_ARCHIVE,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def archive_storage_area(id: UUID, s: UserSession) -> Response:
    return _archive(s, "storage area", "archive_storage_area", id, AREA_IN_USE_ES)
