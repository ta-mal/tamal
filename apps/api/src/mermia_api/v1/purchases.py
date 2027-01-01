"""TM-202: purchases, and a supplier's CFDI turned into one (docs/tamal/03-api-contract.md; the
writes and their rules are `migrations/20261224230000_supplier_invoices.sql`).

- `GET /v1/purchases` and `/{id}` (`purchasing.read`): the caller's locations, without the documents
  that reverse one nor purchases imported before Tamal, which have no location. A confirmed one
  says in `cancel` what `POST .../reverse` (`stock_entries.py`) would change.
- `POST /v1/purchases/import/cfdi` (`purchasing.write`, an account) reads the XML with the parser of
  the price importer, matches its lines (`ingestion/purchase_match.py`) and saves a draft. The file
  is not kept. An invoice to another RFC than the tenant's is refused; no RFC is ever answered.
- `POST /v1/purchases/{id}/confirm` saves everything or nothing. An expense also needs
  `finance.write` (`403`), so who does not hold it is never offered one.
"""

import datetime as dt
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, File, Form, Query, UploadFile
from psycopg.types.json import Jsonb

from mermia_api.ingestion import purchase_match, xmldoc
from mermia_api.ingestion.errors import MalformedReport, UnreadableFile
from mermia_api.ingestion.parsers import cfdi_factura
from mermia_api.ingestion.price_match import find_supplier, invoice_supplier_name
from mermia_api.ingestion.prices import buyer_issues
from mermia_api.ingestion.safe_text import clean
from tamal_contracts import purchasing as pu
from tamal_contracts.common import ErrorCode, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, not_found
from .files import Capped
from .inventory import _RESPONSES, _refused
from .pages import CursorParam, Limit, after, page
from .purchase_orders import _order
from .session import Session, UserSession
from .stock import _see_location
from .stock_entries import ORDER_OF, _ask, _purchase

TAG = "Purchasing"
NOUN = "purchase"
MAX_NAME = 120  # a supplier's
NOT_AN_INVOICE_ES = "Ese archivo no es una factura XML. Pídele el XML a tu proveedor."
TOO_BIG_ES = "Ese archivo es demasiado grande para una factura. Pídele el XML a tu proveedor."
MOVED_ES = "Esta factura se subió después en otra sucursal. Revísala ahí para guardarla."
GONE_ES = "Esta factura ya no está en esta sucursal. Quizá se subió después en otra sucursal."
SAVED_ES = (
    "Esta factura ya se había guardado, y lo que anotaste a mano sigue igual. "
    "Revisa las dos en Compras."
)
NOT_SAME_ES = "Lo que anotaste a mano no viene en esta factura. Ábrela otra vez."
TAKEN_ES = (
    "Lo que anotaste a mano ya está en otra factura que se guardó mientras revisabas. "
    "Revisa y guarda otra vez."
)
CANCELLED_ES = "Lo que anotaste a mano se canceló mientras revisabas. Revisa y guarda otra vez."
ORDER_CANCELLED_ES = "Este pedido se canceló mientras revisabas."
ORDER_CHANGED_ES = "Este pedido cambió mientras revisabas."
OTHER_BUYER_ES = "Esta factura no está a nombre de tu restaurante: trae el RFC de otro."

# Newest first; the cursor is the last purchase of the page before.
_LIST = (
    """
select jsonb_build_object('id', d.id, 'location_id', d.location_id,
  'supplier_id', d.supplier_id, 'supplier_name', coalesce(sp.name, d.issuer_name),
  'status', d.status,
  'capture', case d.kind when 'nota_photo' then 'photo' else d.kind::text end,
  'document_date', d.document_date, 'total', coalesce(d.total, 0), 'folio', d.folio,
  'unmatched_lines', count(l.id) filter (where l.match <> 'matched'),
  'ingredient_names', coalesce(jsonb_agg(distinct i.name) filter (where i.id is not null), '[]'),
  'goods', coalesce((
    select jsonb_agg(jsonb_build_object('ingredient_id', g.id, 'qty', trim_scale(g.qty)::text)
      order by g.id)
    from (select x.ingredient_id as id, sum(x.qty_base) as qty from public.purchase_line x
      where x.tenant_id = d.tenant_id and x.purchase_doc_id = d.id
        and x.ingredient_id is not null and x.qty_base is not null group by x.ingredient_id) g
    ), '[]'), 'purchase_order_id', """
    + ORDER_OF
    + """)
from public.purchase_doc d
join public.location loc on loc.tenant_id = d.tenant_id and loc.id = d.location_id
left join public.supplier sp on sp.tenant_id = d.tenant_id and sp.id = d.supplier_id
left join public.purchase_line l on l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id
left join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
where d.tenant_id = %(tenant)s and d.reverses_purchase_id is null
  and (%(loc)s::uuid is null or d.location_id = %(loc)s)
  and (%(status)s::text is null or d.status::text = %(status)s)
  and (%(supplier)s::uuid is null or d.supplier_id = %(supplier)s)
  and (%(invoice)s::uuid is null or d.kind::text = 'manual' and d.status = 'confirmed'
    and exists (select 1 from public.purchase_doc v
      where v.tenant_id = d.tenant_id and v.id = %(invoice)s and v.location_id = d.location_id
        and coalesce(d.supplier_id = v.supplier_id, d.supplier_id is null))
    and exists (select 1 from public.purchase_line o where o.tenant_id = d.tenant_id
      and o.purchase_doc_id = d.id and o.purchase_order_line_id is not null))
  and (%(start)s::date is null or d.document_date >= %(start)s)
  and (%(end)s::date is null or d.document_date <= %(end)s)
  and (%(cursor)s::uuid is null or (d.document_date, d.created_at, d.id) < (
    select k.document_date, k.created_at, k.id from public.purchase_doc k
    where k.tenant_id = %(tenant)s and k.id = %(cursor)s))
group by d.id, sp.id
order by d.document_date desc, d.created_at desc, d.id desc limit %(limit)s
"""
)
# Row-level security shows the caller's locations only; an expense, only with finance.read.
_VISIBLE = """
select d.status::text from public.purchase_doc d
join public.location loc on loc.tenant_id = d.tenant_id and loc.id = d.location_id
where d.tenant_id = %s and d.id = %s
"""
# Of what was typed by hand: did this invoice already take it (the same save again), may this one
# take it, does another standing invoice have it, was it cancelled, is it this confirmation that
# saved the invoice (`now()` is the start of the transaction), and have the two goods in common?
_SAME = """
select t.id, t.replaced_by_purchase_id is not distinct from d.id,
  t.kind::text = 'manual' and t.location_id = d.location_id
    and coalesce(t.supplier_id = d.supplier_id, t.supplier_id is null),
  exists (select 1 from public.purchase_doc x where x.tenant_id = t.tenant_id
    and x.id = t.replaced_by_purchase_id and x.status = 'confirmed'),
  t.status = 'reversed', d.confirmed_at = now(),
  t.status = 'confirmed' and exists (select 1 from public.purchase_line x
    join public.purchase_line l on l.tenant_id = x.tenant_id and l.ingredient_id = x.ingredient_id
    where x.tenant_id = t.tenant_id and x.purchase_doc_id = t.id and l.purchase_doc_id = d.id)
from public.purchase_doc d join public.purchase_doc t on t.tenant_id = d.tenant_id
where d.tenant_id = %s and d.id = %s and t.id = any(%s)
order by t.id
"""
_DELIVERED = """
select exists (select 1 from public.purchase_line l join public.purchase_order_line o
  on o.tenant_id = l.tenant_id and o.id = l.purchase_order_line_id
  where l.tenant_id = %s and l.purchase_doc_id = any(%s) and o.purchase_order_id = %s)
"""
_COUNTED = """
select i.name from public.purchase_doc d
join public.location loc on loc.tenant_id = d.tenant_id and loc.id = d.location_id
join public.purchase_line l on l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id
join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
where d.tenant_id = %s and d.id = %s and exists (
  select 1 from public.stock_count c
  join public.stock_count_line cl on cl.tenant_id = c.tenant_id and cl.count_id = c.id
  where c.tenant_id = d.tenant_id and c.location_id = d.location_id and c.status = 'closed'
    and cl.ingredient_id = i.id and cl.counted_qty is not null
    and (c.closed_at at time zone loc.timezone - loc.business_day_cutoff::interval)::date
      > d.document_date)
group by i.id, i.name order by min(l.id::text)
"""
# As app.keep_counted_stock decides it, and the `below_zero` of app.purchase_cancel_preview.
_STOCK_STAYS = """
select i.name from public.ingredient i
where i.tenant_id = %(tenant)s and exists (
    select 1 from public.purchase_line l join public.stock_movement m on m.tenant_id = l.tenant_id
      and m.source_type = 'purchase' and m.source_line_id = l.id and m.kind = 'purchase'
    where l.tenant_id = i.tenant_id and l.purchase_doc_id = %(id)s and l.ingredient_id = i.id)
  and not exists (
    select 1 from public.purchase_line l join public.stock_movement m on m.tenant_id = l.tenant_id
      and m.source_type = 'purchase' and m.source_line_id = l.id and m.kind = 'purchase'
    where l.tenant_id = i.tenant_id and l.purchase_doc_id = %(id)s and l.ingredient_id = i.id
      and not exists (
        select 1 from public.stock_count c
        join public.stock_count_line cl on cl.tenant_id = c.tenant_id and cl.count_id = c.id
        where c.tenant_id = m.tenant_id and c.location_id = m.location_id and c.status = 'closed'
          and c.closed_at > m.occurred_at and cl.ingredient_id = i.id
          and cl.counted_qty is not null))
order by i.name, i.id
"""
_LAST_METHOD = """
select payment_method::text from public.expense
where tenant_id = %s and purchase_line_id is not null order by created_at desc, id desc limit 1
"""


def _unprocessable(message_es: str, message: str) -> ApiError:
    return ApiError(422, ErrorCode.validation_error, message, message_es)


class _Upload(Capped):
    refusal = staticmethod(lambda: _unprocessable(TOO_BIG_ES, "The file is too big."))


router = APIRouter()
upload = APIRouter(route_class=_Upload)


@router.get(
    "/purchases",
    tags=[TAG],
    summary="List purchases",
    responses={404: _RESPONSES[404]},
    **perm(P.purchasing_read),
)
def list_purchases(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[pu.PurchaseStatus | None, Query()] = None,
    supplier_id: Annotated[UUID | None, Query()] = None,
    deliveries_for: Annotated[
        UUID | None,
        Query(
            description="An invoice: only what was typed by hand of an order, still stands, and "
            "may be its goods. Of its location, and of its supplier or of an order that names none."
        ),
    ] = None,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[pu.PurchaseSummary]:
    s.require(P.purchasing_read)
    if location_id is not None:
        _see_location(s, location_id)
    rows = s.conn.execute(
        _LIST,
        {
            "tenant": s.caller.tenant_id,
            "loc": location_id,
            "status": status.value if status else None,
            "supplier": supplier_id,
            "invoice": deliveries_for,
            "start": start,
            "end": end,
            "cursor": after(cursor) if cursor else None,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([pu.PurchaseSummary.model_validate(r[0]) for r in rows], limit, lambda x: x.id)


@router.get(
    "/purchases/{id}",
    tags=[TAG],
    summary="Read a purchase",
    responses={404: _RESPONSES[404]},
    **perm(P.purchasing_read),
)
def get_purchase(id: UUID, s: UserSession) -> pu.Purchase:
    s.require(P.purchasing_read)
    seen = s.conn.execute(_VISIBLE, (s.caller.tenant_id, id)).fetchone()
    if seen is None:
        raise not_found(NOUN)
    found = _purchase(s, id)
    if seen[0] == pu.PurchaseStatus.confirmed:
        row = s.conn.execute("select app.purchase_cancel_preview(%s)", (id,)).fetchone()
        assert row is not None
        stays = s.conn.execute(_STOCK_STAYS, {"tenant": s.caller.tenant_id, "id": id}).fetchall()
        found.cancel = pu.CancelPreview.model_validate(
            {**row[0], "stock_stays": [r[0] for r in stays]}
        )
    return found


@upload.post(
    "/purchases/import/cfdi",
    tags=[TAG],
    status_code=201,
    summary="Turn a supplier's CFDI XML into a draft purchase",
    description="Lines are matched with what earlier invoices of the supplier taught. Importing "
    "again an invoice that is still a draft answers that draft; one already saved answers it with "
    "`already_saved`. Drafts move nothing.",
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def import_purchase_cfdi(
    s: UserSession,
    location_id: Annotated[UUID, Form()],
    file: Annotated[UploadFile, File(description="CFDI 4.0 XML")],
) -> pu.PurchaseImportResult:
    if P.purchasing_write not in s.caller.permissions:
        raise _refused(s, NOUN, None)
    data = file.file.read(xmldoc.MAX_BYTES + 1)
    if len(data) > xmldoc.MAX_BYTES:
        raise _unprocessable(TOO_BIG_ES, "The file is too big.")
    doc, warnings = _read(s, data)
    done = _ask(
        s,
        P.purchasing_write,
        NOUN,
        "select purchase_id, already_saved from app.import_purchase(%s, %s)",
        (Jsonb({**doc, "location_id": str(location_id)}), s.request_id),
    )
    if not done[1]:
        warnings += _counted_after(s, done[0])
    last = s.conn.execute(_LAST_METHOD, (s.caller.tenant_id,)).fetchone()
    return pu.PurchaseImportResult(
        purchase=_purchase(s, done[0]),
        already_saved=done[1],
        last_payment_method=last[0] if last else None,
        warnings=[] if done[1] else warnings,
    )


def _counted_after(s: Session, id: UUID) -> list[str]:
    names = [r[0] for r in s.conn.execute(_COUNTED, (s.caller.tenant_id, id)).fetchall()]
    if not names:
        return []
    many = len(names) > 1
    if len(names) > 3:
        names[3:] = [f"{len(names) - 3} más"]
    said = " y ".join(x for x in (", ".join(names[:-1]), names[-1]) if x)
    ask = (
        "Si ya estaban en tu conteo, vuelve a contarlos"
        if many
        else "Si ya estaba en tu conteo, vuelve a contarlo"
    )
    return [f"Contaste {said} después de la fecha de esta factura. {ask} después de guardar."]


def _read(s: Session, data: bytes) -> tuple[dict[str, object], list[str]]:
    """The invoice as `app.import_purchase` takes it, and what to tell the person."""
    tenant = s.caller.tenant_id
    try:
        root = xmldoc.parse_xml(data)
        if not cfdi_factura.matches(root):
            raise UnreadableFile(NOT_AN_INVOICE_ES)
        batch = cfdi_factura.parse(root)
        amounts = cfdi_factura.amounts(root)
    except UnreadableFile as e:
        raise _unprocessable(NOT_AN_INVOICE_ES, f"Not a CFDI: {e.code}.") from None
    except MalformedReport as e:
        raise _unprocessable(e.message_es, f"The invoice was not read: {e.code}.") from None
    refused, notes = buyer_issues(s.conn, tenant, batch)
    if refused:
        raise _unprocessable(OTHER_BUYER_ES, "The invoice is addressed to another RFC.")
    (invoice,) = batch.purchases
    supplier = find_supplier(s.conn, tenant, invoice.supplier)
    known = purchase_match.load(
        s.conn,
        tenant,
        supplier.id if supplier else None,
        expenses=P.finance_write in s.caller.permissions,
    )
    lines = []
    for line, net in zip(invoice.lines, amounts.net, strict=True):
        found = purchase_match.suggest(line.description, line.unit, line.qty, known)
        lines.append(
            {
                "description": line.description,
                "qty": str(line.qty),
                "unit": purchase_match.UNIT_NAMES.get(line.unit.strip().upper(), "unidad"),
                "unit_code": line.unit.strip().upper(),
                "unit_price": str(line.unit_price_net),
                "line_total": net,
                "match": found.match,
                "ingredient_id": found.ingredient_id and str(found.ingredient_id),
                "qty_base": None if found.qty_base is None else str(found.qty_base),
                "expense_category_id": found.category_id and str(found.category_id),
            }
        )
    subtotal = invoice.subtotal - amounts.descuento
    return {
        "cfdi_uuid": str(invoice.cfdi_uuid),
        "folio": amounts.folio,
        "issued_at": invoice.issued_at.isoformat(),
        "document_date": invoice.issued_at.date().isoformat(),
        "subtotal": subtotal,
        # what is on top of the lines; a retention can leave the total under them
        "tax": max(0, invoice.total - subtotal),
        "total": invoice.total,
        "supplier_id": str(supplier.id) if supplier else None,
        "issuer_name": clean(invoice_supplier_name(invoice.supplier), MAX_NAME),
        "issuer_rfc": invoice.supplier.rfc,
        "lines": lines,
    }, [i.message_es for i in [*batch.issues, *notes]]


@router.post(
    "/purchases/{id}/confirm",
    tags=[TAG],
    summary="Confirm a purchase",
    description="Adds stock, records the new ingredient prices and recosts the affected dishes. "
    "`body` says what each line is; without it every line must be matched (409 otherwise). A line "
    "that is an expense makes one, without IVA. Confirming twice does nothing. The purchases in "
    "`same_goods` are cancelled with it, or only the part that this invoice brings, and what it "
    "brings of `purchase_order` counts as received: all of it is saved, or nothing.",
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def confirm_purchase(
    id: UUID, s: UserSession, body: pu.PurchaseConfirm | None = None
) -> pu.Purchase:
    own = {"location_id", "same_goods", "purchase_order"}
    doc = None if body is None else Jsonb(body.model_dump(mode="json", exclude=own))
    call = "select app.confirm_purchase(%s, %s, %s)"
    # it may have moved to a location this person does not see
    if (
        body is not None
        and body.location_id is not None
        and P.purchasing_write in s.caller.permissions
        and s.conn.execute(_VISIBLE, (s.caller.tenant_id, id)).fetchone() is None
    ):
        raise ApiError(404, ErrorCode.not_found, "purchase not found", GONE_ES)
    _ask(s, P.purchasing_write, NOUN, call, (id, doc, s.request_id), id)
    saved = _purchase(s, id)
    # After the write, which holds the draft's lock: nobody can move it in between, and an error
    # takes the whole write back.
    if body is not None and body.location_id not in (None, saved.location_id):
        raise ApiError(409, ErrorCode.conflict, "The draft moved to another location.", MOVED_ES)
    order = None if body is None else body.purchase_order
    if body is not None and body.same_goods and _cancel_same(s, id, body.same_goods, order):
        order = None  # it counts for it already
    if order is not None:
        call = "select app.link_invoice_order(%s, %s, %s)"
        args = (id, Jsonb(order.model_dump(mode="json")), s.request_id)
        _ask(s, P.purchasing_write, "purchase order", call, args, order.id)
        return _purchase(s, id)
    return saved


def _cancel_same(
    s: Session, id: UUID, typed: list[UUID], order: pu.PurchaseConfirmOrder | None
) -> bool:
    """All of it with the save, or nothing. True: `order` is the one that these came of."""
    rows = s.conn.execute(_SAME, (s.caller.tenant_id, id, typed)).fetchall()
    if len(rows) != len(set(typed)):
        raise ApiError(422, ErrorCode.validation_error, "Not the same goods.", NOT_SAME_ES)
    rows = [r for r in rows if not r[1]]  # this invoice took it: its answer was lost
    for _, _, may, taken, cancelled, saved_now, common in rows:
        if not may:
            raise ApiError(422, ErrorCode.validation_error, "Not the same goods.", NOT_SAME_ES)
        if taken:
            raise ApiError(409, ErrorCode.conflict, "Another invoice took it.", TAKEN_ES)
        if cancelled:
            raise ApiError(409, ErrorCode.conflict, "It was cancelled.", CANCELLED_ES)
        if not saved_now:
            raise ApiError(409, ErrorCode.conflict, "The invoice was already saved.", SAVED_ES)
        if not common:
            raise ApiError(422, ErrorCode.validation_error, "Not the same goods.", NOT_SAME_ES)
    args = (s.caller.tenant_id, typed, order and order.id)
    [theirs] = s.conn.execute(_DELIVERED, args).fetchone() or [False]
    if rows and order is not None and theirs:  # as it is before this invoice changes it
        now = _order(s, order.id)
        if now.status is pu.PurchaseOrderStatus.cancelled:
            raise ApiError(409, ErrorCode.conflict, "It was cancelled.", ORDER_CANCELLED_ES)
        if {x.line_id: x.received_base for x in order.lines} != {
            x.id: x.received_base for x in now.lines
        }:
            raise ApiError(409, ErrorCode.conflict, "The order changed.", ORDER_CHANGED_ES)
    for hand, *_ in rows:
        call = "select app.split_delivery(%s, %s, %s)"  # what the invoice does not bring stays
        _ask(s, P.purchasing_write, NOUN, call, (hand, id, s.request_id), hand)
        call = "select app.reverse_purchase(%s, %s)"
        _ask(s, P.purchasing_write, NOUN, call, (hand, s.request_id), hand)
    if rows:  # what came for an order still came, as this invoice says
        call = "select app.replace_deliveries(%s, %s, %s)"
        _ask(s, P.purchasing_write, NOUN, call, (typed, id, s.request_id), id)
    return bool(theirs)
