"""TM-2069: what was asked of a supplier and is still to come (docs/tamal/03-api-contract.md; the
writes and their rules are `migrations/20261230102059_purchase_orders.sql`).

- `GET /v1/purchase-orders` and `/{id}` (`purchasing.read`): row-level security shows the caller's
  locations only. What came, what is pending and the status are read from the deliveries that
  stand, so reversing one (`POST /v1/purchases/{id}/reverse`) is all it takes to undo it.
- `POST /v1/purchase-orders`, `/{id}/receipts` and `/{id}/cancel` (`purchasing.write`, an account).
  An order moves nothing; a receipt is a confirmed purchase, entered as `POST
  /v1/inventory/receipts` enters one.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from tamal_contracts import purchasing as pu
from tamal_contracts.common import Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import not_found
from .inventory import _RESPONSES, _refused
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .stock import _see_location
from .stock_entries import _ask, _create, _purchase, _write
from .writes import IdempotencyKey, idempotent

TAG = "Purchasing"
NOUN = "purchase order"

# Newest first (the id is a UUIDv7, in creation order). A replaced delivery is its invoice.
_ORDERS = """
select jsonb_build_object('id', o.id, 'location_id', o.location_id, 'supplier_id', o.supplier_id,
  'supplier_name', sp.name, 'status', o.status, 'created_by', o.created_by,
  'created_at', o.created_at, 'cancelled_by', o.cancelled_by, 'cancelled_at', o.cancelled_at,
  'lines', (
    select jsonb_agg(jsonb_build_object('id', l.id, 'ingredient_id', l.ingredient_id,
      'ingredient_name', i.name, 'base_unit', i.base_unit, 'qty', trim_scale(l.qty)::text,
      'unit', l.unit, 'qty_base', trim_scale(l.qty_base)::text,
      'received_base', trim_scale(r.qty)::text,
      'pending_base', case when o.cancelled_at is null
        then trim_scale(greatest(l.qty_base - r.qty, 0))::text else '0' end,
      'extra_base', trim_scale(greatest(r.qty - l.qty_base, 0))::text) order by l.id)
    from public.purchase_order_line l
    join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
    cross join lateral (select app.order_line_received(l.id) as qty) r
    where l.tenant_id = o.tenant_id and l.purchase_order_id = o.id),
  'deliveries', coalesce((
    select jsonb_agg(jsonb_build_object('purchase_id', d.id, 'status', d.status,
      'received_at', d.received_at, 'total', coalesce(d.total, 0)) order by d.received_at, d.id)
    from public.purchase_doc d
    where d.tenant_id = o.tenant_id and d.id in (
      select case when n.status = 'confirmed' then n.id else x.id end
      from public.purchase_order_line l
      join public.purchase_line pl on pl.tenant_id = l.tenant_id
        and pl.purchase_order_line_id = l.id
      join public.purchase_doc x on x.tenant_id = pl.tenant_id and x.id = pl.purchase_doc_id
      left join public.purchase_doc n on n.tenant_id = x.tenant_id
        and n.id = x.replaced_by_purchase_id
      where l.tenant_id = o.tenant_id and l.purchase_order_id = o.id)), '[]'))
from (select p.*, app.purchase_order_status(p.id) as status from public.purchase_order p
  where p.tenant_id = %(tenant)s and (%(id)s::uuid is null or p.id = %(id)s)
    and (%(loc)s::uuid is null or p.location_id = %(loc)s)
    and (%(supplier)s::uuid is null or p.supplier_id = %(supplier)s)
    and (%(cursor)s::uuid is null or p.id < %(cursor)s)) o
left join public.supplier sp on sp.tenant_id = o.tenant_id and sp.id = o.supplier_id
where %(status)s::text is null or o.status = %(status)s
order by o.id desc limit %(limit)s
"""

router = APIRouter()


def _orders(
    s: Session,
    id: UUID | None = None,
    loc: UUID | None = None,
    status: str | None = None,
    supplier: UUID | None = None,
    cursor: UUID | None = None,
    limit: int = 1,
) -> list[pu.PurchaseOrder]:
    args = {
        "tenant": s.caller.tenant_id,
        "id": id,
        "loc": loc,
        "status": status,
        "supplier": supplier,
        "cursor": cursor,
        "limit": limit,
    }
    return [pu.PurchaseOrder.model_validate(r[0]) for r in s.conn.execute(_ORDERS, args).fetchall()]


def _order(s: Session, id: UUID) -> pu.PurchaseOrder:
    found = _orders(s, id)
    if not found:
        raise not_found(NOUN)
    return found[0]


@router.get(
    "/purchase-orders",
    tags=[TAG],
    summary="List purchase orders",
    description="The newest first.",
    responses={404: _RESPONSES[404]},
    **perm(P.purchasing_read),
)
def list_purchase_orders(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[pu.PurchaseOrderStatus | None, Query()] = None,
    supplier_id: Annotated[UUID | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[pu.PurchaseOrder]:
    s.require(P.purchasing_read)
    if location_id is not None:
        _see_location(s, location_id)
    rows = _orders(
        s,
        loc=location_id,
        status=status.value if status else None,
        supplier=supplier_id,
        cursor=after(cursor) if cursor else None,
        limit=limit + 1,
    )
    return page(rows, limit, lambda x: x.id)


@router.post(
    "/purchase-orders",
    tags=[TAG],
    status_code=201,
    summary="Save a purchase order",
    description="Only saves what was asked for: it is not sent to the supplier, and it moves no "
    "stock, no cost and no expense.",
    response_model=pu.PurchaseOrder,
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def create_purchase_order(
    body: pu.PurchaseOrderCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s,
        P.purchasing_write,
        NOUN,
        "create_purchase_order",
        body,
        idempotency_key,
        "POST /v1/purchase-orders",
        _order,
    )


@router.get(
    "/purchase-orders/{id}",
    tags=[TAG],
    summary="Read a purchase order",
    responses={404: _RESPONSES[404]},
    **perm(P.purchasing_read),
)
def get_purchase_order(id: UUID, s: UserSession) -> pu.PurchaseOrder:
    s.require(P.purchasing_read)
    return _order(s, id)


@router.post(
    "/purchase-orders/{id}/receipts",
    tags=[TAG],
    status_code=201,
    summary="Receive a delivery of an order",
    description="Saved as a confirmed purchase: stock rises and each ingredient's cost becomes "
    "what was paid, without IVA, over the quantity. More than what was ordered can come. An order "
    "with nothing pending takes no more (`409`). Undo it with `POST /v1/purchases/{id}/reverse`.",
    response_model=pu.Purchase,
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def receive_purchase_order(
    id: UUID, body: pu.PurchaseOrderReceipt, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    if P.purchasing_write not in s.caller.permissions:
        raise _refused(s, NOUN, id)

    def receive() -> pu.Purchase:
        call = "select app.receive_purchase_order(%s, %s, %s)"
        args = (id, Jsonb(body.model_dump(mode="json")), s.request_id)
        return _purchase(s, _ask(s, P.purchasing_write, NOUN, call, args, id)[0])

    # the order is part of the operation: the same key and lines for another one is a conflict
    return idempotent(s, idempotency_key, f"POST /v1/purchase-orders/{id}/receipts", body, receive)


@router.post(
    "/purchase-orders/{id}/cancel",
    tags=[TAG],
    summary="Cancel what is pending of an order",
    description="What came stays, with its purchases. Cancelling twice does nothing; an order that "
    "came whole has nothing to cancel (`409`).",
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def cancel_purchase_order(id: UUID, s: UserSession) -> pu.PurchaseOrder:
    return _order(s, _write(s, P.purchasing_write, NOUN, "cancel_purchase_order", id, id))
