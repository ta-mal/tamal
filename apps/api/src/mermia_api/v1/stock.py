"""TM-181: the back office reads the stock and its ledger and adjusts it on the real API
(docs/tamal/03-api-contract.md, the inventory routes; the mock is apps/mock-api `routes_erp.py`).

- `GET /v1/inventory/stock?location_id=` needs `inventory.read`: one item per ingredient that has
  a level (`ingredient_location`) or a movement at the location, never a preparation (TM-184: it
  has no stock, selling it deducts what is inside). `on_hand` is `stock_level`;
  `status` is `negative` (below 0) before `below_min` (under the minimum), then `ok`, or `no_level`
  with no minimum. `unit_cost` is the cost today (`app.ingredient_cost`) and `value` is
  on_hand x cost in centavos; both null for a caller without `costing.read` (row-level security
  empties the prices and recipes). `last_counted_at` is the level's, else the latest count movement.
- `GET /v1/inventory/movements` is the ledger, costing data: `costing.read`.
- `POST /v1/inventory/adjustments` needs `inventory.write` on an account session (the contract
  gives adjustments to it, not to `inventory.count`), rechecked in the database
  (`migrations/20261213150000_stock_adjustments.sql` has the rules). `Idempotency-Key` replays the
  first answer; a new `source_id` per request, so a retry without the key adds movements.
- A location the caller does not see (another tenant's, or a one-location manager's other one)
  is `404`. Negative stock is allowed and shows in `status`.
"""

import datetime as dt
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from tamal_contracts import inventory as inv
from tamal_contracts.common import ErrorCode, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, not_found
from .inventory import _RESPONSES, _refused, _run
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

router = APIRouter()
TAG = "Inventory"
HAS_MOVEMENTS_ES = "Este ingrediente ya tiene movimientos en esta sucursal: usa un ajuste."
NO_BATCHES_ES = "Las preparaciones no llevan existencias: al vender se descuentan sus ingredientes."


def _needs(permission: P) -> Any:
    """Checked before the query is validated, so a caller without it gets 403, not 422."""

    def check(s: UserSession) -> None:
        s.require(permission)

    return Depends(check)


LocationId = Annotated[UUID, Query(description="The location to answer for.")]

# Per ingredient of the location: its level and stock row, cost today and status; the outer
# query filters on the status.
_STOCK = """
select * from (
  select i.id, i.name, i.base_unit::text, il.storage_area_id,
    trim_scale(coalesce(sl.on_hand, 0))::text as on_hand, c.cost,
    case when c.cost is not null
      then round(coalesce(sl.on_hand, 0) * c.cost * 100)::bigint end as value,
    trim_scale(il.min_qty)::text as min_qty, trim_scale(il.max_qty)::text as max_qty,
    case when coalesce(sl.on_hand, 0) < 0 then 'negative'
      when il.min_qty is null then 'no_level'
      when coalesce(sl.on_hand, 0) < il.min_qty then 'below_min' else 'ok' end as status,
    coalesce(sl.last_counted_at, (
      select max(m.occurred_at) from public.stock_movement m
      where m.tenant_id = i.tenant_id and m.location_id = %(loc)s and m.ingredient_id = i.id
        and m.source_type = 'stock_count'
        -- an undone count leaves its movements and no document
        and exists (select 1 from public.stock_count c
                    where c.tenant_id = m.tenant_id and c.id = m.source_id))) as last_counted_at
  from public.ingredient i
  left join public.ingredient_location il
    on il.tenant_id = i.tenant_id and il.ingredient_id = i.id and il.location_id = %(loc)s
  left join public.stock_level sl
    on sl.tenant_id = i.tenant_id and sl.ingredient_id = i.id and sl.location_id = %(loc)s
  cross join lateral (
    select app.ingredient_cost(i.id, i.is_prepared, app.business_today(%(loc)s)) as cost) c
  where i.tenant_id = %(tenant)s and not i.is_prepared
    and (il.id is not null or sl.id is not null)
    and (i.is_active or coalesce(sl.on_hand, 0) <> 0)
) s
where s.id > %(after)s and (%(area)s::uuid is null or s.storage_area_id = %(area)s)
  and (%(status)s::text is null or s.status = %(status)s)
order by s.id limit %(limit)s
"""

_MOVEMENT = """
select m.id, m.location_id, m.ingredient_id, m.kind::text, trim_scale(m.qty_delta)::text,
  trim_scale(m.unit_cost)::text, m.value, m.occurred_at, m.business_date,
  case m.source_type when 'stock_count' then 'count' else m.source_type end,
  coalesce(l.purchase_doc_id, m.source_id), m.created_by, m.note
from public.stock_movement m
-- the line may be in another purchase now (`app.split_delivery`), and the ledger is append-only
left join public.purchase_line l on m.source_type = 'purchase' and m.kind = 'purchase'
  and l.tenant_id = m.tenant_id and l.id = m.source_line_id
where m.tenant_id = %(tenant)s and m.id > %(after)s
"""


def _stock_item(r: tuple[Any, ...]) -> inv.StockItem:
    return inv.StockItem(
        ingredient_id=r[0],
        name=r[1],
        base_unit=r[2],
        storage_area_id=r[3],
        on_hand=r[4],
        unit_cost=r[5],
        value=r[6],
        min_qty=r[7],
        max_qty=r[8],
        status=r[9],
        last_counted_at=r[10],
    )


def _movement(r: tuple[Any, ...]) -> inv.StockMovement:
    return inv.StockMovement(
        id=r[0],
        location_id=r[1],
        ingredient_id=r[2],
        kind=r[3],
        qty_delta=r[4],
        unit_cost=r[5],
        value=r[6],
        occurred_at=r[7],
        business_date=r[8],
        source=r[9],
        source_id=r[10],
        created_by=r[11],
        note=r[12],
    )


def _see_location(s: Session, location_id: UUID) -> None:
    """404 for a location that is not there or not the caller's."""
    found = s.conn.execute(
        "select 1 from public.location where id = %s and tenant_id = %s",
        (location_id, s.caller.tenant_id),
    ).fetchone()
    if found is None:
        raise not_found("location")


@router.get(
    "/inventory/stock",
    tags=[TAG],
    summary="What should be on the shelf",
    description="Theoretical stock: the sum of the ledger, valued at today's cost. "
    "`unit_cost` and `value` are null for a caller without `costing.read`.",
    responses={404: _RESPONSES[404]},
    dependencies=[_needs(P.inventory_read)],
    **perm(P.inventory_read),
)
def list_stock(
    location_id: LocationId,
    s: UserSession,
    storage_area_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[inv.StockStatus | None, Query()] = None,
    limit: Limit = 200,
    cursor: CursorParam = None,
) -> Page[inv.StockItem]:
    s.require(P.inventory_read)
    _see_location(s, location_id)
    rows = s.conn.execute(
        _STOCK,
        {
            "loc": location_id,
            "tenant": s.caller.tenant_id,
            "after": after(cursor),
            "area": storage_area_id,
            "status": status.value if status else None,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([_stock_item(r) for r in rows], limit, lambda x: x.ingredient_id)


@router.get(
    "/inventory/movements",
    tags=[TAG],
    summary="The stock ledger",
    description="Costing data: besides its money, a sale's or a dish's waste movements add up "
    "to the recipe. The kitchen reads stock on hand in `GET /v1/inventory/stock`.",
    responses={404: _RESPONSES[404]},
    dependencies=[_needs(P.costing_read)],
    **perm(P.costing_read),
)
def list_stock_movements(
    location_id: LocationId,
    s: UserSession,
    ingredient_id: Annotated[UUID | None, Query()] = None,
    kind: Annotated[inv.MovementKind | None, Query()] = None,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    newest_first: Annotated[
        bool, Query(description="The last to happen first. By default, as they were written.")
    ] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.StockMovement]:
    s.require(P.costing_read)
    _see_location(s, location_id)
    at = after(cursor)
    rows = s.conn.execute(
        _MOVEMENT
        + """ and m.location_id = %(loc)s
  and (%(ingredient)s::uuid is null or m.ingredient_id = %(ingredient)s)
  and (%(kind)s::text is null or m.kind::text = %(kind)s)
  and (%(start)s::date is null or m.business_date >= %(start)s)
  and (%(end)s::date is null or m.business_date <= %(end)s)
  and (%(before)s::uuid is null or (m.occurred_at, m.id) < (
    select b.occurred_at, b.id from public.stock_movement b
    where b.tenant_id = m.tenant_id and b.id = %(before)s))
order by """
        + ("m.occurred_at desc, m.id desc" if newest_first else "m.id")
        + " limit %(limit)s",
        {
            "tenant": s.caller.tenant_id,
            "after": UUID(int=0) if newest_first else at,
            "before": at if newest_first and cursor is not None else None,
            "loc": location_id,
            "ingredient": ingredient_id,
            "kind": kind.value if kind else None,
            "start": start,
            "end": end,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([_movement(r) for r in rows], limit, lambda m: m.id)


@router.post(
    "/inventory/adjustments",
    tags=[TAG],
    status_code=201,
    summary="Opening balance or a manual adjustment",
    description="An opening balance is what there is, only for an ingredient with no movements "
    "at the location (else `409`); a manual adjustment is a signed change, never 0.",
    response_model=inv.AdjustmentResult,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def create_stock_adjustment(
    body: inv.AdjustmentCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, "stock adjustment", None)

    def create() -> inv.AdjustmentResult:
        row = _run(
            s,
            "adjustment",
            None,
            HAS_MOVEMENTS_ES,
            lambda: s.conn.execute(
                "select adjustment_id from app.create_stock_adjustment(%s, %s)",
                (Jsonb(body.model_dump(mode="json")), s.request_id),
            ).fetchone(),
        )
        # read under costing.read RLS: every role that holds inventory.write holds it today
        made = s.conn.execute(
            _MOVEMENT + " and m.source_type = 'adjustment' and m.source_id = %(src)s order by m.id",
            {"tenant": s.caller.tenant_id, "after": UUID(int=0), "src": row[0]},
        ).fetchall()
        return inv.AdjustmentResult(movements=[_movement(r) for r in made])

    return idempotent(s, idempotency_key, "POST /v1/inventory/adjustments", body, create)


# Production batches (TM-183): only the ones recorded before TM-184 ------------------------------
# `consumed` is the batch's 'production_out' movements and `unit_cost` its production_batch_cost:
# row-level security empties both for a caller without `costing.read` (the left join, the
# subquery), so the kitchen reads the batch with `consumed = []` and a null cost.
_BATCH = """
select b.id, b.location_id, b.recipe_id, b.ingredient_id, trim_scale(b.produced_qty)::text,
  trim_scale(b.expected_qty)::text, trim_scale(c.unit_cost)::text, b.produced_at, b.created_by,
  b.note,
  coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'location_id', m.location_id,
      'ingredient_id', m.ingredient_id, 'kind', m.kind::text,
      'qty_delta', trim_scale(m.qty_delta)::text,
      'unit_cost', trim_scale(m.unit_cost)::text, 'value', m.value, 'occurred_at', m.occurred_at,
      'business_date', m.business_date, 'source', 'production', 'source_id', m.source_id,
      'created_by', m.created_by, 'note', m.note) order by m.id)
    from public.stock_movement m
    where m.tenant_id = b.tenant_id and m.source_type = 'production' and m.source_id = b.id
      and m.kind = 'production_out'), '[]')
from public.production_batch b
left join public.production_batch_cost c
  on c.tenant_id = b.tenant_id and c.production_batch_id = b.id
where b.tenant_id = %(tenant)s
"""


def _batch(r: tuple[Any, ...]) -> inv.ProductionBatch:
    return inv.ProductionBatch(
        id=r[0],
        location_id=r[1],
        recipe_id=r[2],
        ingredient_id=r[3],
        produced_qty=r[4],
        expected_qty=r[5],
        unit_cost=r[6],
        produced_at=r[7],
        created_by=r[8],
        note=r[9],
        consumed=r[10],
    )


@router.get(
    "/inventory/production",
    tags=[TAG],
    summary="List production batches",
    description="For a caller without `costing.read`, `unit_cost` is null and `consumed` "
    "(rows of the stock ledger) is empty.",
    responses={404: _RESPONSES[404]},
    dependencies=[_needs(P.inventory_read)],
    **perm(P.inventory_read),
)
def list_production_batches(
    location_id: LocationId, s: UserSession, limit: Limit = 50, cursor: CursorParam = None
) -> Page[inv.ProductionBatch]:
    s.require(P.inventory_read)
    _see_location(s, location_id)
    rows = s.conn.execute(
        _BATCH + " and b.location_id = %(loc)s and b.id > %(after)s order by b.id limit %(limit)s",
        {
            "tenant": s.caller.tenant_id,
            "loc": location_id,
            "after": after(cursor),
            "limit": limit + 1,
        },
    ).fetchall()
    return page([_batch(r) for r in rows], limit, lambda b: b.id)


@router.post(
    "/inventory/production",
    tags=[TAG],
    status_code=201,
    summary="Record a production batch",
    description="Always `409`: a preparation has no stock of its own. Selling a dish deducts the "
    "ingredients of its preparations, so a batch would take them out twice.",
    response_model=inv.ProductionBatch,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def create_production_batch(
    body: inv.ProductionCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    if P.inventory_write not in s.caller.permissions:
        raise _refused(s, "production batch", None)
    raise ApiError(409, ErrorCode.conflict, "A preparation has no stock of its own.", NO_BATCHES_ES)
