"""TM-184: goods in, waste and a count, each in one step on the real API
(docs/tamal/03-api-contract.md, the inventory routes; the rules are in
`migrations/20261224160000_simple_inventory.sql`).

- `POST /v1/inventory/receipts` (`purchasing.write`) is a confirmed purchase of one line: stock
  rises and the ingredient's price today is what was paid, without IVA. `POST
  /v1/purchases/{id}/reverse` takes both back, once (`409` after), and an invoice's expenses too
  (`purchases.py`; `403` for who cannot write expenses).
- `/v1/inventory/waste`: `GET` with `inventory.read`, `POST` and `DELETE` with `inventory.waste`.
  A dish or a preparation is taken as the bought ingredients inside. `value` comes from
  `waste_entry_cost`, which row-level security empties for a caller without `costing.read`.
- `POST /v1/inventory/quick-counts` and `DELETE /v1/inventory/counts/{id}` (`inventory.write`).
- `GET /v1/inventory/counts` (`inventory.count`) and `/{id}/variance` (`costing.read`), TM-208. The
  difference of an ingredient is the sum of its count's movements in the ledger, so it is the
  stock's and the income statement's `inventory_shortage` even after a sale from before it arrives
  (`migrations/20261224180000_sales_before_a_count.sql`); what was expected is counted - difference.
  Both are read as the caller: row-level security keeps the ledger to `costing.read`.

Every write is an account session's (never a PIN), rechecked against the membership in the
database, and writes one audit row. `Idempotency-Key` replays the first answer; the body's own
`id` sent again answers the document already stored. A location, an ingredient or a document the
caller does not see is `404`.
"""

import datetime as dt
from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from pydantic import BaseModel

from tamal_contracts import inventory as inv
from tamal_contracts import purchasing as pu
from tamal_contracts.common import ErrorCode, Page
from tamal_contracts.permissions import Permission as P
from tamal_contracts.variance import over_tolerance, variance

from .core import perm
from .errors import ApiError, not_found
from .inventory import _RESPONSES, _refused, _run
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .stock import TAG, LocationId, _needs, _see_location
from .writes import IdempotencyKey, idempotent

router = APIRouter()


def _write(
    s: Session, permission: P, noun: str, call: str, arg: Any, id: UUID | None = None
) -> Any:
    """`app.<call>(arg, request id)`: what it answers, its refusals as the API's."""
    return _ask(s, permission, noun, f"select app.{call}(%s, %s)", (arg, s.request_id), id)[0]


def _ask(
    s: Session, permission: P, noun: str, sql: str, args: tuple[Any, ...], id: UUID | None = None
) -> Any:
    if permission not in s.caller.permissions:
        raise _refused(s, noun, id)

    def run() -> Any:
        try:
            return s.conn.execute(sql, args).fetchone()
        except psycopg.errors.InsufficientPrivilege as exc:
            if exc.diag.message_hint is None:
                raise
            _refused(s, noun, id)  # logged as any other; the hint says what is missing
            raise ApiError(
                403, ErrorCode.forbidden, "Missing finance.write.", exc.diag.message_hint
            ) from None

    return _run(s, noun, id, "", run)


def _create[T: BaseModel](
    s: Session,
    permission: P,
    noun: str,
    call: str,
    body: BaseModel,
    key: str | None,
    route: str,
    read: Callable[[Session, Any], T],
) -> JSONResponse:
    if permission not in s.caller.permissions:
        raise _refused(s, noun, None)
    doc = Jsonb(body.model_dump(mode="json"))
    return idempotent(s, key, route, body, lambda: read(s, _write(s, permission, noun, call, doc)))


# Goods in ---------------------------------------------------------------------------------------
# The order the purchase `d` is a delivery of; not one that counts through the delivery it replaced.
ORDER_OF = """(select ol.purchase_order_id from public.purchase_line pl
    join public.purchase_order_line ol on ol.tenant_id = pl.tenant_id
      and ol.id = pl.purchase_order_line_id
    where pl.tenant_id = d.tenant_id and pl.purchase_doc_id = d.id and not exists (
      select 1 from public.purchase_doc t join public.purchase_line tl
        on tl.tenant_id = t.tenant_id and tl.purchase_doc_id = t.id
      where t.tenant_id = d.tenant_id and t.replaced_by_purchase_id = d.id
        and tl.purchase_order_line_id is not null) limit 1)"""
_PURCHASE = (
    """
select jsonb_build_object('id', d.id, 'location_id', d.location_id, 'supplier_id', d.supplier_id,
  'supplier_name', coalesce(sp.name, d.issuer_name), 'status', d.status,
  'capture', case d.kind when 'nota_photo' then 'photo' else d.kind::text end,
  'document_date', d.document_date, 'received_at', d.received_at, 'cfdi_uuid', d.cfdi_uuid,
  'file_id', d.raw_file_id, 'subtotal', coalesce(d.subtotal, 0), 'tax', coalesce(d.tax, 0),
  'total', coalesce(d.total, 0), 'created_by', d.created_by, 'confirmed_by', d.confirmed_by,
  'confirmed_at', d.confirmed_at, 'reverses_purchase_id', d.reverses_purchase_id, 'note', d.note,
  'version', d.version, 'folio', d.folio,
  'purchase_order_id', """
    + ORDER_OF
    + """,
  'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'description', l.description,
      'ingredient_id', l.ingredient_id, 'match', l.match, 'qty', trim_scale(l.qty)::text,
      'unit', l.unit, 'unit_price', trim_scale(l.unit_price_net)::text,
      'line_total', coalesce(l.line_total, round(l.qty * l.unit_price_net * 100)::bigint),
      'qty_base', trim_scale(l.qty_base)::text, 'ingredient_name', i.name, 'base_unit', i.base_unit,
      'qty_per_unit', trim_scale(round(l.qty_base / nullif(l.qty, 0), 6))::text,
      'last_unit_cost', case when d.status = 'draft' and i.id is not null then (
        select trim_scale(p.unit_price_net)::text
        from app.price_of_record(i.id, app.business_today()) p) end,
      'expense_category_id', l.expense_category_id, 'expense_category_name', c.name) order by l.id)
    from public.purchase_line l
    left join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
    left join public.expense_category c on c.tenant_id = l.tenant_id
      and c.id = l.expense_category_id
    where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id), '[]'))
from public.purchase_doc d
left join public.supplier sp on sp.tenant_id = d.tenant_id and sp.id = d.supplier_id
where d.tenant_id = %s and d.id = %s
"""
)


def _purchase(s: Session, id: UUID) -> pu.Purchase:
    # read under purchasing.read RLS: every role that holds purchasing.write holds it today
    row = s.conn.execute(_PURCHASE, (s.caller.tenant_id, id)).fetchone()
    assert row is not None
    return pu.Purchase.model_validate(row[0])


@router.post(
    "/inventory/receipts",
    tags=[TAG],
    status_code=201,
    summary="Goods in",
    description="Saved as a confirmed purchase of one line: stock rises and the ingredient's cost "
    "becomes what was paid, without IVA, over the quantity. Undo it with "
    "`POST /v1/purchases/{id}/reverse`.",
    response_model=pu.Purchase,
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def create_receipt(
    body: inv.ReceiptCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s,
        P.purchasing_write,
        "receipt",
        "create_receipt",
        body,
        idempotency_key,
        "POST /v1/inventory/receipts",
        _purchase,
    )


@router.post(
    "/purchases/{id}/reverse",
    tags=["Purchasing"],
    summary="Reverse a confirmed purchase",
    description="Creates a reversing document that takes the stock back out. The original stays, "
    "its costs go back and the expenses it made are removed. Its invoice can be imported again.",
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def reverse_purchase(id: UUID, s: UserSession) -> pu.Purchase:
    return _purchase(s, _write(s, P.purchasing_write, "purchase", "reverse_purchase", id, id))


# Waste --------------------------------------------------------------------------------------------
_WASTE_VALUE = "`value` is null for a caller without `costing.read`."

# Newest first; the cursor is the last entry of the page before.
_WASTE = """
select jsonb_build_object('id', e.id, 'location_id', e.location_id,
  'subject_kind', case when e.menu_item_id is null then 'ingredient' else 'menu_item' end,
  'subject_id', coalesce(e.menu_item_id, e.ingredient_id), 'subject_name', coalesce(m.name, i.name),
  'qty', trim_scale(e.qty)::text,
  'unit', case when e.menu_item_id is null then e.unit else 'pza' end,
  'reason_code', e.reason_code, 'note', e.note, 'photo_file_id', e.photo_file_id,
  'value', c.value, 'occurred_at', e.occurred_at, 'business_date', e.business_date,
  'created_by', e.created_by, 'source', e.source)
from public.waste_entry e
left join public.menu_item m on m.tenant_id = e.tenant_id and m.id = e.menu_item_id
left join public.ingredient i on i.tenant_id = e.tenant_id and i.id = e.ingredient_id
left join public.waste_entry_cost c on c.tenant_id = e.tenant_id and c.waste_entry_id = e.id
where e.tenant_id = %(tenant)s and e.location_id = %(loc)s
  and (%(start)s::date is null or e.business_date >= %(start)s)
  and (%(end)s::date is null or e.business_date <= %(end)s)
  and (%(cursor)s::uuid is null or (e.occurred_at, e.id) < (
    select k.occurred_at, k.id from public.waste_entry k where k.id = %(cursor)s))
order by e.occurred_at desc, e.id desc limit %(limit)s
"""


def _made_waste(s: Session, doc: dict[str, Any]) -> inv.WasteEntry:
    """The database answers the entry (a cashier records waste and reads none); the value is read
    as the caller, so row-level security hides it without `costing.read`."""
    cost = s.conn.execute(
        "select value from public.waste_entry_cost where tenant_id = %s and waste_entry_id = %s",
        (s.caller.tenant_id, doc["id"]),
    ).fetchone()
    return inv.WasteEntry.model_validate({**doc, "value": cost[0] if cost else None})


@router.get(
    "/inventory/waste",
    tags=[TAG],
    summary="List waste",
    description=_WASTE_VALUE,
    responses={404: _RESPONSES[404]},
    dependencies=[_needs(P.inventory_read)],
    **perm(P.inventory_read),
)
def list_waste(
    location_id: LocationId,
    s: UserSession,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.WasteEntry]:
    s.require(P.inventory_read)
    _see_location(s, location_id)
    rows = s.conn.execute(
        _WASTE,
        {
            "tenant": s.caller.tenant_id,
            "loc": location_id,
            "start": start,
            "end": end,
            "cursor": after(cursor) if cursor else None,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([inv.WasteEntry.model_validate(r[0]) for r in rows], limit, lambda w: w.id)


@router.post(
    "/inventory/waste",
    tags=[TAG],
    status_code=201,
    summary="Record waste",
    description="Of an ingredient, a preparation or a finished dish; the last two are deducted by "
    "their ingredients. Valued at today's cost. " + _WASTE_VALUE,
    response_model=inv.WasteEntry,
    responses=_RESPONSES,
    **perm(P.inventory_waste),
)
def create_waste(
    body: inv.WasteCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s,
        P.inventory_waste,
        "waste entry",
        "create_waste",
        body,
        idempotency_key,
        "POST /v1/inventory/waste",
        _made_waste,
    )


@router.delete(
    "/inventory/waste/{id}",
    tags=[TAG],
    status_code=204,
    summary="Undo waste",
    description="Puts the stock back and removes the entry. Only one recorded in the back office: "
    "the waste of a voided line follows its order (`409`).",
    responses=_RESPONSES,
    **perm(P.inventory_waste),
)
def undo_waste(id: UUID, s: UserSession) -> Response:
    _write(s, P.inventory_waste, "waste entry", "undo_waste", id, id)
    return Response(status_code=204)


# Counts -------------------------------------------------------------------------------------------
_COUNT = """
select jsonb_build_object('id', c.id, 'location_id', c.location_id,
  'storage_area_ids', c.storage_area_ids, 'status', c.status, 'started_at', c.started_at,
  'started_by', c.started_by, 'closed_at', c.closed_at, 'closed_by', c.closed_by, 'note', c.note,
  'version', c.version, 'progress', jsonb_build_object('total', count(l.id),
    'counted', count(l.counted_qty)),
  'lines', coalesce(jsonb_agg(jsonb_build_object('ingredient_id', l.ingredient_id, 'name', i.name,
    'base_unit', i.base_unit, 'storage_area_id', l.storage_area_id,
    'counted_qty', trim_scale(l.counted_qty)::text, 'entries', l.entries,
    'counted_by', l.counted_by, 'counted_at', l.counted_at) order by i.name, l.id)
    filter (where l.id is not null), '[]'))
from public.stock_count c
left join public.stock_count_line l on l.tenant_id = c.tenant_id and l.count_id = c.id
left join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
where c.tenant_id = %s and c.id = %s
group by c.id
"""


def _count(s: Session, id: UUID) -> inv.Count:
    row = s.conn.execute(_COUNT, (s.caller.tenant_id, id)).fetchone()
    assert row is not None
    return inv.Count.model_validate(row[0])


@router.post(
    "/inventory/quick-counts",
    tags=[TAG],
    status_code=201,
    summary="Count in one step",
    description="Saves and closes a count: stock becomes what was typed. The expected quantity is "
    "the stock at that moment.",
    response_model=inv.Count,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def create_quick_count(
    body: inv.QuickCountCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s,
        P.inventory_write,
        "count",
        "create_quick_count",
        body,
        idempotency_key,
        "POST /v1/inventory/quick-counts",
        _count,
    )


@router.delete(
    "/inventory/counts/{id}",
    tags=[TAG],
    status_code=204,
    summary="Undo a closed count",
    description="Takes back exactly what the count added or removed, on the count's own day.",
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def undo_count(id: UUID, s: UserSession) -> Response:
    _write(s, P.inventory_write, "count", "undo_stock_count", id, id)
    return Response(status_code=204)


# Newest first; the cursor is the last count of the page before.
_COUNTS = """
select jsonb_build_object('id', c.id, 'location_id', c.location_id,
  'storage_area_ids', c.storage_area_ids, 'status', c.status, 'started_at', c.started_at,
  'closed_at', c.closed_at,
  'progress', (select jsonb_build_object('total', count(*), 'counted', count(l.counted_qty))
    from public.stock_count_line l where l.tenant_id = c.tenant_id and l.count_id = c.id),
  'difference_value', case when c.status = 'closed' and %(costs)s then coalesce((
    select sum(m.value) from public.stock_movement m
    where m.tenant_id = c.tenant_id and m.source_type = 'stock_count' and m.source_id = c.id
      and m.kind = 'count_adjustment'), 0) end)
from public.stock_count c
where c.tenant_id = %(tenant)s and c.location_id = %(loc)s
  and (%(status)s::text is null or c.status::text = %(status)s)
  and (%(cursor)s::uuid is null or (c.started_at, c.id) < (
    select k.started_at, k.id from public.stock_count k where k.id = %(cursor)s))
order by c.started_at desc, c.id desc limit %(limit)s
"""

# `waste` is from the ingredient's count before this one, at the location, to this one.
_DIFFERENCES = """
select l.ingredient_id, i.name, i.base_unit::text, l.storage_area_id, trim_scale(l.counted_qty),
  trim_scale(coalesce(m.qty, 0)), x.unit_cost, m.value,
  trim_scale(coalesce(il.tolerance_pct, (t.settings ->> 'variance_tolerance_pct')::numeric, 3)),
  trim_scale(coalesce(w.qty, 0))
from public.stock_count c
join public.tenant t on t.id = c.tenant_id
join public.stock_count_line l
  on l.tenant_id = c.tenant_id and l.count_id = c.id and l.counted_qty is not null
join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
left join public.stock_count_expected x on x.tenant_id = l.tenant_id and x.count_line_id = l.id
left join public.ingredient_location il on il.tenant_id = l.tenant_id
  and il.ingredient_id = l.ingredient_id and il.location_id = c.location_id
left join (
  select ingredient_id, sum(qty_delta) as qty, sum(value) as value from public.stock_movement
  where tenant_id = %(tenant)s and source_type = 'stock_count' and source_id = %(id)s
    and kind = 'count_adjustment'
  group by ingredient_id
) m on m.ingredient_id = l.ingredient_id
cross join lateral (
  select - sum(s.qty_delta) as qty from public.stock_movement s
  where s.tenant_id = c.tenant_id and s.location_id = c.location_id
    and s.ingredient_id = l.ingredient_id and s.kind = 'waste' and s.occurred_at <= c.closed_at
    and s.occurred_at > coalesce((
      select max(o.closed_at) from public.stock_count o
      join public.stock_count_line ol on ol.tenant_id = o.tenant_id and ol.count_id = o.id
      where o.tenant_id = c.tenant_id and o.location_id = c.location_id
        and o.closed_at < c.closed_at and ol.ingredient_id = l.ingredient_id
        and ol.counted_qty is not null), '-infinity')
) w
where c.tenant_id = %(tenant)s and c.id = %(id)s
"""


@router.get(
    "/inventory/counts",
    tags=[TAG],
    summary="List physical counts",
    description="`difference_value` is null for a caller without `costing.read`.",
    responses={404: _RESPONSES[404]},
    dependencies=[_needs(P.inventory_count)],
    **perm(P.inventory_count),
)
def list_counts(
    location_id: LocationId,
    s: UserSession,
    status: Annotated[inv.CountStatus | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[inv.CountSummary]:
    s.require(P.inventory_count)
    _see_location(s, location_id)
    rows = s.conn.execute(
        _COUNTS,
        {
            "tenant": s.caller.tenant_id,
            "loc": location_id,
            "costs": P.costing_read in s.caller.permissions,
            "status": status.value if status else None,
            "cursor": after(cursor) if cursor else None,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([inv.CountSummary.model_validate(r[0]) for r in rows], limit, lambda c: c.id)


def _difference(r: tuple[Any, ...]) -> inv.VarianceLine:
    counted, difference, cost, tolerance = r[4], r[5], r[6], r[8]
    return inv.VarianceLine(
        ingredient_id=r[0],
        name=r[1],
        base_unit=r[2],
        storage_area_id=r[3],
        expected_qty=counted - difference,
        counted_qty=counted,
        difference_qty=difference,
        unit_cost=cost,
        difference_value=None if cost is None else int(r[7] or 0),
        tolerance_pct=tolerance,
        over_tolerance=over_tolerance(counted - difference, difference, tolerance),
        waste_qty=r[9],
    )


@router.get(
    "/inventory/counts/{id}/variance",
    tags=[TAG],
    summary="Theoretical versus real",
    description="Costing data: what the count expected and what the difference is worth, as the "
    "ledger has it now. The person counting never sees the expected quantity. An open count has "
    "none yet (`409`).",
    responses={404: _RESPONSES[404], 409: _RESPONSES[409]},
    **perm(P.costing_read),
)
def get_count_variance(id: UUID, s: UserSession) -> inv.Variance:
    s.require(P.costing_read)
    args = {"tenant": s.caller.tenant_id, "id": id}
    count = s.conn.execute(
        "select location_id, closed_at from public.stock_count"
        " where tenant_id = %(tenant)s and id = %(id)s",
        args,
    ).fetchone()
    if count is None:
        raise not_found("count")
    if count[1] is None:
        raise ApiError(
            409, ErrorCode.conflict, "The count is open.",
            "Este conteo sigue abierto: todavía no tiene diferencias.",
        )  # fmt: skip
    areas = s.conn.execute(
        "select id, name from public.storage_area where tenant_id = %s and location_id = %s"
        " order by sort_order, name",
        (s.caller.tenant_id, count[0]),
    ).fetchall()
    lines = [_difference(r) for r in s.conn.execute(_DIFFERENCES, args).fetchall()]
    return variance(id, count[0], count[1], lines, [(a, name) for a, name in areas])
