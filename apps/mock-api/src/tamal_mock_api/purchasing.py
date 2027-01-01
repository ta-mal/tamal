"""TM-202: a supplier's invoice becomes a purchase, over the storeroom of `inventory`. TM-2069: what
was ordered and is still to come, at the end.

Reads a real CFDI 4.0 simply (the API's parser is the strict one), remembers what each supplier's
words mean, and on confirm brings the goods in and makes the expenses.
"""

import datetime as dt
import re
import unicodedata
from collections.abc import Callable, Sequence
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal, InvalidOperation
from uuid import UUID, uuid4, uuid5
from xml.etree import ElementTree

from tamal_contracts import finance as f
from tamal_contracts import inventory as inv
from tamal_contracts import purchasing as pu
from tamal_contracts.common import ErrorCode, Model
from tamal_mock_api import demo
from tamal_mock_api.inventory import InventoryState, goods_of
from tamal_mock_api.kit import ApiError, find

D = Decimal
MAX_BYTES, MAX_LINES = 1024 * 1024, 500
CFDI = "{http://www.sat.gob.mx/cfd/4}"
TFD = "{http://www.sat.gob.mx/TimbreFiscalDigital}"
UNITS = {
    "KGM": "kg", "GRM": "g", "LTR": "l", "MLT": "ml", "H87": "pza", "EA": "pza", "XUN": "pza",
    "XBX": "caja",
}  # fmt: skip
_KILOS = re.compile(r"\b(\d+(?:\.\d+)?) ?KG?S?\b", re.IGNORECASE)  # "JITOM SALAD 10K"
# The demo has no "Limpieza": its nearest category.
_EXPENSES = {
    "Insumos varios": re.compile(r"clor|jabon|deterg|limpi|desinf|escob|trapead"),
    "Luz, agua y gas": re.compile(r"\bgas\b"),
    "Mantenimiento": re.compile(r"foco|refacc|reparac"),
}


def _bad(message: str, message_es: str) -> ApiError:
    return ApiError(422, ErrorCode.validation_error, message, message_es)


def _not_same() -> ApiError:
    says = "Lo que anotaste a mano no viene en esta factura. Ábrela otra vez."
    return _bad("not the same goods", says)


TAKEN_ES = (
    "Lo que anotaste a mano ya está en otra factura que se guardó mientras revisabas. "
    "Revisa y guarda otra vez."
)
CANCELLED_ES = "Lo que anotaste a mano se canceló mientras revisabas. Revisa y guarda otra vez."


def _conflict(message: str, message_es: str) -> ApiError:
    return ApiError(409, ErrorCode.conflict, message, message_es)


def _not_an_invoice() -> ApiError:
    return _bad(
        "not a CFDI 4.0 invoice",
        "Ese archivo no es una factura XML. Pídele el XML a tu proveedor.",
    )


def _plain(text: str) -> str:
    bare = unicodedata.normalize("NFD", text)
    return " ".join("".join(c for c in bare if not unicodedata.combining(c)).lower().split())


def _cents(text: str | None) -> int:
    return int((D(text or "0") * 100).quantize(D(1), rounding=ROUND_HALF_UP))


def _root(data: bytes) -> ElementTree.Element:
    # No DOCTYPE, so no entities: nothing expands and nothing is fetched.
    if len(data) > MAX_BYTES or b"\x00" in data or b"<!DOCTYPE" in data.upper():
        raise _not_an_invoice()
    try:
        root = ElementTree.fromstring(data.decode("utf-8-sig"))
    except (ElementTree.ParseError, UnicodeDecodeError) as error:
        raise _not_an_invoice() from error
    if root.tag != f"{CFDI}Comprobante" or root.get("TipoDeComprobante") != "I":
        raise _not_an_invoice()
    return root


def read(
    held: InventoryState, data: bytes, location_id: UUID, spends: bool
) -> pu.PurchaseImportResult:
    root = _root(data)
    try:
        return _draft(held, root, location_id, spends)
    except (KeyError, ValueError, InvalidOperation, ZeroDivisionError, AttributeError) as error:
        raise _not_an_invoice() from error


def own_name(suppliers: Sequence[pu.Supplier], row: pu.Supplier) -> pu.Supplier:
    """As the real API (TM-2223): `409` when another active supplier has its name."""
    if row.is_active and any(
        s.is_active and s.id != row.id and _plain(s.name) == _plain(row.name) for s in suppliers
    ):
        raise ApiError(
            409,
            ErrorCode.conflict,
            "The supplier already exists.",
            "Ya hay un proveedor con ese nombre. Elígelo de la lista o usa otro nombre.",
        )
    return row


def _seller(held: InventoryState, rfc: str, name: str) -> pu.Supplier | None:
    """As the real API: by its RFC, or the only one of that name with no other RFC on file."""
    by_rfc = next((s for s in held.suppliers if s.rfc == rfc), None)
    named = [s for s in held.suppliers if _plain(s.name) == _plain(name)]
    return by_rfc or (named[0] if len(named) == 1 and not named[0].rfc else None)


def _draft(
    held: InventoryState, root: ElementTree.Element, location_id: UUID, spends: bool
) -> pu.PurchaseImportResult:
    stamp = root.find(f"{CFDI}Complemento/{TFD}TimbreFiscalDigital")
    issuer = root.find(f"{CFDI}Emisor")
    concepts = root.findall(f"{CFDI}Conceptos/{CFDI}Concepto")
    if stamp is None or issuer is None or not 0 < len(concepts) <= MAX_LINES:
        raise ValueError("incomplete invoice")
    cfdi_uuid, rfc = UUID(stamp.attrib["UUID"]), issuer.attrib["Rfc"]
    same = [p for p in held.purchases.values() if p.cfdi_uuid == cfdi_uuid]
    paid = held.last_payment_method
    for old in same:
        if old.status is pu.PurchaseStatus.confirmed:
            return pu.PurchaseImportResult(
                purchase=old, already_saved=True, last_payment_method=paid
            )
    draft = next((p.id for p in same if p.status is pu.PurchaseStatus.draft), None)
    supplier = _seller(held, rfc, issuer.attrib["Nombre"])
    id = draft or uuid4()
    lines = [_line(held, id, n, rfc, c) for n, c in enumerate(concepts)]
    if not spends:  # never offered an expense
        no = {"expense_category_id": None, "expense_category_name": None}
        ask = {**no, "match": pu.LineMatch.unmatched}
        lines = [x.model_copy(update=ask) if x.expense_category_id else x for x in lines]
    subtotal, total = sum(x.line_total for x in lines), _cents(root.attrib["Total"])
    purchase = pu.Purchase(
        id=id,
        location_id=location_id,
        supplier_id=supplier.id if supplier else None,
        supplier_name=supplier.name if supplier else issuer.attrib["Nombre"].title(),
        status=pu.PurchaseStatus.draft,
        capture=pu.CaptureMethod.cfdi,
        document_date=dt.datetime.fromisoformat(root.attrib["Fecha"]).date(),
        cfdi_uuid=cfdi_uuid,
        lines=lines,
        subtotal=subtotal,
        tax=total - subtotal,
        total=total,
        created_by=demo.MARISOL,
        version=1,
        folio="-".join(x for x in (root.get("Serie"), root.get("Folio")) if x) or None,
    )
    held.purchases[id] = purchase
    held.issuers[id] = rfc
    return pu.PurchaseImportResult(purchase=purchase, last_payment_method=paid)


def _line(
    held: InventoryState, purchase_id: UUID, n: int, rfc: str, x: ElementTree.Element
) -> pu.PurchaseLine:
    text, qty = " ".join(x.attrib["Descripcion"].split()), D(x.attrib["Cantidad"])
    total = _cents(x.attrib["Importe"]) - _cents(x.get("Descuento"))
    unit = UNITS.get(x.attrib["ClaveUnidad"]) or x.get("Unidad", "unidad").lower()
    line = pu.PurchaseLine(
        id=uuid5(purchase_id, str(n)),
        description=text,
        match=pu.LineMatch.unmatched,
        qty=qty,
        unit=unit,
        unit_price=(D(total) / 100 / qty).quantize(D("0.000001")),
        line_total=total,
    )
    taught = held.learned.get((rfc, _plain(text)))
    if taught and (known := taught[-1][1]) is not None:
        return _decided(held, line, known)
    words = _plain(text)
    bought = [i for i in held.raw() if not i.is_prepared]
    exact = next((i for i in bought if _plain(i.name) == words), None)
    alike = exact or next(
        (i for w in words.split() if len(w) >= 5
         for i in bought if any(part.startswith(w) for part in _plain(i.name).split())),
        None,
    )  # fmt: skip
    if alike is None:
        category = next((n for n, says in _EXPENSES.items() if says.search(words)), None)
        found = next((c for c in held.categories if c.name == category), None)
        return line.model_copy(update=_category(found))
    kilos = _KILOS.search(text)
    per = _per_unit(held, alike, unit)
    if per is None and kilos is not None and alike.base_unit == "g":
        per = D(kilos[1]) * 1000
    match = pu.LineMatch.matched if exact else pu.LineMatch.suggested
    return line.model_copy(update={**_ingredient(line, alike, per), "match": match})


def _per_unit(held: InventoryState, row: inv.Ingredient, unit: str) -> Decimal | None:
    try:
        return held.base(row, D(1), unit)
    except ApiError:
        return None


def _ingredient(
    line: pu.PurchaseLine, row: inv.Ingredient, per: Decimal | None
) -> dict[str, object]:
    base = None if per is None else line.qty * per
    now, change = row.current_cost, None
    if base and now:
        new = D(line.line_total) / 100 / base
        change = min((new / now - 1) * 100, D(999)).quantize(D("0.1"))
    return {
        "ingredient_id": row.id,
        "ingredient_name": row.name,
        "base_unit": row.base_unit,
        "qty_per_unit": per,
        "qty_base": base,
        "last_unit_cost": now,
        "price_change_pct": change,
    }


def _category(row: f.ExpenseCategory | None) -> dict[str, object]:
    if row is None:
        return {}
    return {"expense_category_id": row.id, "expense_category_name": row.name}


def _decided(
    held: InventoryState, line: pu.PurchaseLine, says: pu.PurchaseLineDecision
) -> pu.PurchaseLine:
    """The line with what a person said of it, now or in an earlier invoice."""
    blank = line.model_copy(
        update={
            **dict.fromkeys(("ingredient_id", "ingredient_name", "base_unit", "qty_per_unit")),
            **dict.fromkeys(("qty_base", "last_unit_cost", "price_change_pct")),
            **dict.fromkeys(("expense_category_id", "expense_category_name")),
            "match": pu.LineMatch.matched,
        }
    )
    if says.ingredient_id is not None:
        row = held.ingredient(says.ingredient_id)
        per = says.qty_per_unit or _per_unit(held, row, line.unit)
        return blank.model_copy(update=_ingredient(line, row, per))
    if says.expense_category_id is not None:
        found = find(held.categories, says.expense_category_id, "expense category")
        return blank.model_copy(update=_category(found))
    return blank.model_copy(update={"match": pu.LineMatch.unmatched})


def may_be(held: InventoryState, id: UUID, invoice: UUID) -> bool:
    """A standing delivery of an order, typed by hand, of the invoice's location and supplier."""
    x, of = held.purchases[id], held.purchases.get(invoice)
    return (
        of is not None
        and x.purchase_order_id is not None
        and (x.capture, x.status) == (pu.CaptureMethod.manual, pu.PurchaseStatus.confirmed)
        and x.location_id == of.location_id
        and x.supplier_id in (None, of.supplier_id)
    )


def _takes(
    held: InventoryState, invoice: pu.Purchase, said: set[UUID], brings: set[UUID | None]
) -> list[pu.Purchase]:
    """What was typed by hand and this invoice takes with its save; not what it took before."""
    hand = [x for x in held.purchases.values() if x.id in said]
    known = len(hand) == len(said)
    hand = [x for x in hand if held.replaced.get(x.id) != invoice.id]
    if not known or any(
        (x.capture, x.location_id) != (pu.CaptureMethod.manual, invoice.location_id)
        or x.supplier_id not in (None, invoice.supplier_id)
        for x in hand
    ):
        raise _not_same()
    if any(_stands(held, x.id).id != x.id for x in hand):
        raise _conflict("another invoice took it", TAKEN_ES)
    if any(x.status is pu.PurchaseStatus.reversed for x in hand):
        raise _conflict("it was cancelled", CANCELLED_ES)
    if hand and invoice.status is pu.PurchaseStatus.confirmed:
        raise _conflict(
            "already saved",
            "Esta factura ya se había guardado, y lo que anotaste a mano sigue igual. "
            "Revisa las dos en Compras.",
        )
    if any(brings.isdisjoint(y.ingredient_id for y in x.lines) for x in hand):
        raise _not_same()
    return hand


def confirm(held: InventoryState, id: UUID, body: pu.PurchaseConfirm | None) -> pu.Purchase:
    draft = find(list(held.purchases.values()), id, "purchase")
    if body is not None and body.location_id not in (None, draft.location_id):
        raise ApiError(
            409, ErrorCode.conflict, "moved to another location",
            "Esta factura se subió después en otra sucursal. Revísala ahí para guardarla.",
        )  # fmt: skip
    said = set(body.same_goods if body else [])
    if draft.status is pu.PurchaseStatus.confirmed:
        _takes(held, draft, said, set())
        if body is not None and body.purchase_order is not None:
            asked = _order_of(held, draft, body.purchase_order.id)
            took = {held.purchases[x].purchase_order_id for x in said}
            if asked.id not in {draft.purchase_order_id, *took}:
                raise _conflict(
                    "already saved without this order",
                    "Esta factura ya se había guardado sin este pedido. Revísala en Compras.",
                )
        return draft
    if draft.status is pu.PurchaseStatus.reversed:
        raise ApiError(409, ErrorCode.conflict, "reversed", "Esa compra ya se canceló.")
    lines = draft.lines
    if body is None:
        if any(x.match is not pu.LineMatch.matched for x in lines):
            raise ApiError(409, ErrorCode.conflict, "unmatched lines", "Falta aclarar un producto.")
    else:
        says = {x.line_id: x for x in body.lines}
        if len(says) != len(body.lines) or says.keys() != {x.id for x in lines}:
            raise _bad("every line, once", "Falta aclarar un producto.")
        lines = [_decided(held, x, says[x.id]) for x in lines]
    if any(x.ingredient_id is not None and not (x.qty_base or 0) > 0 for x in lines):
        raise _bad("qty_per_unit is needed", "Escribe cuánto trae cada unidad.")
    brings = {x.ingredient_id for x in lines}
    hand = _takes(held, draft, said, brings)
    typed = [x.id for x in hand]
    counts_for_an_order = any(x.purchase_order_id for x in hand)
    order = None
    if body is None or body.purchase_order is None:
        pass
    elif body.purchase_order.id in {x.purchase_order_id for x in hand}:
        _still(order_shown(held, body.purchase_order.id), body.purchase_order)
    else:
        order = _asked_for(held, draft, body.purchase_order, brings, counts_for_an_order)
    spent = [x for x in lines if x.expense_category_id is not None]
    method = body.payment_method if body else None
    if spent and method is None:
        raise _bad("payment_method is needed", "Elige cómo la pagaste.")
    now = dt.datetime.now(dt.UTC)
    made = draft.model_copy(
        update={
            "lines": lines,
            "status": pu.PurchaseStatus.confirmed,
            "confirmed_by": demo.MARISOL,
            "confirmed_at": now,
            "received_at": now,
            "version": draft.version + 1,
            "purchase_order_id": order.id if order else None,
        }
    )
    held.purchases[id] = made
    held.enter(made)
    for x in spent:
        if method is None or x.expense_category_id is None or x.line_total == 0:
            continue
        expense = f.Expense(
            id=uuid4(),
            location_id=made.location_id,
            category_id=x.expense_category_id,
            amount=x.line_total,
            business_date=made.document_date,
            payment_method=method,
            description=x.description,
            supplier_id=made.supplier_id,
            created_by=demo.MARISOL,
            created_at=now,
            version=1,
        )
        held.expenses.append(expense)
        held.purchase_expenses.setdefault(id, set()).add(expense.id)
        held.last_payment_method = method
    if id in held.issuers and body is not None:
        taught: dict[str, list[pu.PurchaseLineDecision]] = {}
        for line in draft.lines:
            taught.setdefault(_plain(line.description), []).append(says[line.id])
        for words, answers in taught.items():
            first = answers[0]
            same = all(x == first.model_copy(update={"line_id": x.line_id}) for x in answers)
            clear = same and (first.ingredient_id or first.expense_category_id)
            held.learned.setdefault((held.issuers[id], words), []).append(
                (id, first if clear else None)
            )
    for one in hand:
        held.split(one, {x for x in brings if x is not None})
        held.reverse(one.id)
    held.replaced |= dict.fromkeys(typed, id)
    _count_what_nobody_typed(held, made, typed)
    for asked_line in order.lines if order else []:
        if asked_line.ingredient_id in brings:
            came = _brings([made], asked_line.ingredient_id)
            held.deliveries.setdefault(asked_line.id, []).append((id, came))
    return made


def _order_of(held: InventoryState, invoice: pu.Purchase, id: UUID) -> pu.PurchaseOrder:
    """Another location's or supplier's is as one that does not exist; one may name no supplier."""
    mine = [
        x
        for x in held.orders.values()
        if x.location_id == invoice.location_id and x.supplier_id in (None, invoice.supplier_id)
    ]
    return order_shown(held, find(mine, id, "purchase order").id)


def _still(now: pu.PurchaseOrder, seen: pu.PurchaseConfirmOrder) -> None:
    if now.status is pu.PurchaseOrderStatus.cancelled:
        raise _conflict("cancelled", "Este pedido se canceló mientras revisabas.")
    if {x.line_id: x.received_base for x in seen.lines} != {
        x.id: x.received_base for x in now.lines
    }:
        raise _conflict("changed", "Este pedido cambió mientras revisabas.")


def _asked_for(
    held: InventoryState,
    invoice: pu.Purchase,
    seen: pu.PurchaseConfirmOrder,
    brings: set[UUID | None],
    counts_for_an_order: bool,
) -> pu.PurchaseOrder:
    now = _order_of(held, invoice, seen.id)
    if counts_for_an_order:
        raise _bad(
            "the delivery it replaces already counts for an order",
            "Lo que anotaste a mano ya cuenta para un pedido. Ábrela otra vez.",
        )
    _still(now, seen)
    if now.status is not pu.PurchaseOrderStatus.pending:
        raise _conflict("nothing is pending", "Este pedido ya se recibió completo.")
    if brings.isdisjoint(x.ingredient_id for x in now.lines):
        raise _bad("nothing of the order", "Esta factura no trae nada de ese pedido.")
    return now


def _count_what_nobody_typed(held: InventoryState, made: pu.Purchase, typed: list[UUID]) -> None:
    """What the invoice brought and its deliveries did not say counts for what ordered it."""
    said = {x.ingredient_id for id in typed for x in held.purchases[id].lines}
    theirs = {held.purchases[id].purchase_order_id for id in typed}
    shown = [order_shown(held, id) for id in held.orders if id in theirs]
    for x in made.lines:
        if x.ingredient_id is None or x.ingredient_id in said:
            continue
        lines = [y for o in shown for y in o.lines if y.ingredient_id == x.ingredient_id]
        lines.sort(key=lambda y: y.pending_base <= 0)
        if lines:
            held.deliveries.setdefault(lines[0].id, []).append((made.id, x.qty_base or D(0)))


def shown(held: InventoryState, id: UUID, spends: bool) -> pu.Purchase:
    purchase = find(list(held.purchases.values()), id, "purchase")
    if purchase.status is not pu.PurchaseStatus.confirmed:
        return purchase
    return purchase.model_copy(update={"cancel": held.cancel_preview(purchase, spends)})


def summaries(held: InventoryState) -> list[pu.PurchaseSummary]:
    """The newest first."""
    rows = sorted(
        reversed(list(held.purchases.values())), key=lambda p: p.document_date, reverse=True
    )
    return [
        demo.purchase_summary(p).model_copy(
            update={
                "folio": p.folio,
                "supplier_id": p.supplier_id,
                "purchase_order_id": p.purchase_order_id,
                "ingredient_names": [x.ingredient_name for x in p.lines if x.ingredient_name],
                "goods": [
                    pu.PurchasedGood(ingredient_id=id, qty=qty)
                    for id, (qty, _) in goods_of(p).items()
                ],
            }
        )
        for p in rows
    ]


# Orders -------------------------------------------------------------------------------------------


def once[T: Model](held: InventoryState, key: str | None, said: str, run: Callable[[], T]) -> T:
    """The first answer again for the same `Idempotency-Key`; 409 when it said something else."""
    if key is None:
        return run()
    if key not in held.order_keys:
        held.order_keys[key] = (said, run())
    before, answer = held.order_keys[key]
    if before != said:
        raise ApiError(
            409,
            ErrorCode.idempotency_conflict,
            "This Idempotency-Key was used for a different request.",
            "Esta operación ya se envió con otros datos.",
        )
    return answer  # type: ignore[return-value]


def _stands(held: InventoryState, id: UUID) -> pu.Purchase:
    """A delivery, or the invoice that stands in its place."""
    other = held.purchases.get(held.replaced.get(id, id))
    if other is not None and other.status is pu.PurchaseStatus.confirmed:
        return other
    return held.purchases[id]


def _brings(purchases: list[pu.Purchase], ingredient_id: UUID) -> Decimal:
    lines = [x for p in purchases for x in p.lines if x.ingredient_id == ingredient_id]
    return sum((x.qty_base or D(0) for x in lines), D(0))


def _came(held: InventoryState, delivery: UUID, ingredient_id: UUID, typed: Decimal) -> Decimal:
    """What a delivery brought: as typed, or its share of what the invoice in its place says."""
    made = _stands(held, delivery)
    if made.status is not pu.PurchaseStatus.confirmed:
        return D(0)
    if made.id == delivery:
        return typed
    replaced = [held.purchases[x] for x, by in held.replaced.items() if by == made.id]
    share = typed / _brings(replaced, ingredient_id)
    return (share * _brings([made], ingredient_id)).quantize(D("0.000001"), ROUND_HALF_UP)


def _gap(ordered: Decimal, received: Decimal) -> Decimal:
    """What is missing (below 0 = it came over); a trace of rounding is not goods."""
    left = ordered - received
    return D(0) if abs(left) <= min(ordered * D("0.00001"), D("0.01")) else left


def order_shown(held: InventoryState, id: UUID) -> pu.PurchaseOrder:
    """With what came of it and what is pending now."""
    saved = find(list(held.orders.values()), id, "purchase order")
    lines, came = [], {}
    for x in saved.lines:
        got = D(0)
        for purchase_id, qty in held.deliveries.get(x.id, []):
            made = _stands(held, purchase_id)
            came[made.id] = made
            got += _came(held, purchase_id, x.ingredient_id, qty)
        gap = _gap(x.qty_base, got)
        left = D(0) if saved.cancelled_at else max(gap, D(0))
        now = {"received_base": got, "pending_base": left, "extra_base": max(-gap, D(0))}
        lines.append(x.model_copy(update=now))
    status = pu.PurchaseOrderStatus.received
    if saved.cancelled_at:
        status = pu.PurchaseOrderStatus.cancelled
    elif any(x.pending_base for x in lines):
        status = pu.PurchaseOrderStatus.pending
    deliveries = [
        pu.PurchaseOrderDelivery(
            purchase_id=p.id, status=p.status, received_at=p.received_at, total=p.total
        )
        for p in sorted(came.values(), key=lambda p: str(p.received_at))
        if p.received_at is not None
    ]
    return saved.model_copy(update={"lines": lines, "deliveries": deliveries, "status": status})


def order(held: InventoryState, body: pu.PurchaseOrderCreate) -> pu.PurchaseOrder:
    held.can_sell(body.supplier_id)
    seller = find(held.suppliers, body.supplier_id, "supplier") if body.supplier_id else None
    lines = []
    for x in body.lines:
        row, base = held.bought(x.ingredient_id, x.qty, x.unit)
        lines.append(
            pu.PurchaseOrderLine(
                id=uuid4(),
                ingredient_id=row.id,
                ingredient_name=row.name,
                base_unit=row.base_unit,
                qty=x.qty,
                unit=x.unit,
                qty_base=base,
                received_base=D(0),
                pending_base=base,
                extra_base=D(0),
            )
        )
    made = pu.PurchaseOrder(
        id=uuid4(),
        location_id=body.location_id,
        supplier_id=seller.id if seller else None,
        supplier_name=seller.name if seller else None,
        status=pu.PurchaseOrderStatus.pending,
        lines=lines,
        deliveries=[],
        created_by=demo.MARISOL,
        created_at=dt.datetime.now(dt.UTC),
    )
    held.orders[made.id] = made
    return made


def deliver(held: InventoryState, id: UUID, body: pu.PurchaseOrderReceipt) -> pu.Purchase:
    asked = order_shown(held, id)
    if asked.status is not pu.PurchaseOrderStatus.pending:
        says = "Este pedido ya se recibió completo."
        if asked.status is pu.PurchaseOrderStatus.cancelled:
            says = "Este pedido se canceló: registra la mercancía sin pedido."
        raise ApiError(409, ErrorCode.conflict, "nothing is pending", says)
    lines = {x.id: x for x in asked.lines}
    if not {x.line_id for x in body.lines} <= lines.keys():
        raise _bad(
            "not a line of the order",
            "Esos productos no son los de este pedido. Ábrelo otra vez.",
        )
    goods = [
        inv.ReceiptCreate(
            location_id=asked.location_id,
            ingredient_id=lines[x.line_id].ingredient_id,
            **x.model_dump(exclude={"line_id"}),
        )
        for x in body.lines
    ]
    made = held.enter_typed(goods, uuid4(), asked)
    for said, got in zip(body.lines, made.lines, strict=True):
        held.deliveries.setdefault(said.line_id, []).append((made.id, got.qty_base or D(0)))
    return made


def cancel_order(held: InventoryState, id: UUID) -> pu.PurchaseOrder:
    now = order_shown(held, id)
    if now.status is pu.PurchaseOrderStatus.received:
        says = "Este pedido ya se recibió completo: no queda nada por cancelar."
        raise ApiError(409, ErrorCode.conflict, "nothing is pending", says)
    if now.status is pu.PurchaseOrderStatus.pending:
        gone = {"cancelled_at": dt.datetime.now(dt.UTC), "cancelled_by": demo.MARISOL}
        held.orders[id] = held.orders[id].model_copy(update=gone)
    return order_shown(held, id)


def on_order(held: InventoryState, location_id: UUID) -> dict[UUID, Decimal]:
    """Still to come of each ingredient at a location."""
    coming: dict[UUID, Decimal] = {}
    for id, saved in held.orders.items():
        if saved.location_id != location_id:
            continue
        for x in order_shown(held, id).lines:
            coming[x.ingredient_id] = coming.get(x.ingredient_id, D(0)) + x.pending_base
    return coming


def _last_seller(held: InventoryState, ingredient_id: UUID) -> UUID | None:
    active = {s.id for s in held.suppliers if s.is_active}
    bought = [
        p
        for p in held.purchases.values()
        if p.status is pu.PurchaseStatus.confirmed
        and p.supplier_id in active
        and any(x.ingredient_id == ingredient_id for x in p.lines)
    ]
    return max(bought, key=lambda p: p.document_date).supplier_id if bought else None


def reorder(held: InventoryState, location_id: UUID) -> pu.ReorderSuggestions:
    """As the real API: what is under its minimum, by its own supplier or the last one it was
    bought from, never an archived one."""
    names = {s.id: s.name for s in held.suppliers if s.is_active}
    coming = on_order(held, location_id)
    groups: dict[UUID | None, list[pu.ReorderLine]] = {}
    for i in sorted(held.listed(), key=lambda i: i.name.lower()):
        level = next((x for x in i.levels if x.location_id == location_id), None)
        if level is None or level.min_qty is None or i.is_prepared or not i.is_active:
            continue
        have, low, high = held.on_hand(i.id), level.min_qty, level.max_qty
        need = (high if high is not None and high > low else low) - max(have, D(0))
        need -= coming.get(i.id, D(0))
        if have >= low or need <= 0:
            continue
        pack = next((u for u in i.purchase_units if u.is_default), None)
        packs = None if pack is None else (need / pack.qty_base).to_integral_value(ROUND_CEILING)
        qty = need if pack is None or packs is None else packs * pack.qty_base
        cost = i.current_cost
        own = i.default_supplier_id
        seller = own if own in names else _last_seller(held, i.id)
        groups.setdefault(seller, []).append(
            pu.ReorderLine(
                ingredient_id=i.id,
                name=i.name,
                on_hand=have,
                on_order=coming.get(i.id, D(0)),
                min_qty=low,
                max_qty=high,
                suggested_qty=need,
                suggested_purchase=None
                if pack is None or packs is None
                else pu.PurchaseUnitQty(qty=packs, unit_name=pack.name),
                last_unit_price=cost,
                estimated_cost=None
                if cost is None
                else int((qty * cost * 100).quantize(D(1), ROUND_HALF_UP)),
            )
        )
    return pu.ReorderSuggestions(
        location_id=location_id,
        generated_at=dt.datetime.now(dt.UTC),
        groups=[
            pu.ReorderGroup(
                supplier_id=seller,
                supplier_name=names[seller] if seller else None,
                lines=lines,
                estimated_total=sum(x.estimated_cost or 0 for x in lines),
                share_text_es="\n".join(
                    [
                        f"Hola, te hago un pedido para {demo.TENANT.name}:",
                        "",
                        *(f"- {x.suggested_qty.normalize():f} de {x.name}" for x in lines),
                        "",
                        "Gracias.",
                    ]
                ),
            )
            for seller, lines in sorted(
                groups.items(),
                key=lambda g: (g[0] is None, -len(g[1]), names[g[0]] if g[0] else ""),
            )
        ],
    )
