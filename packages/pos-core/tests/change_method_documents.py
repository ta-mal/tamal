"""#1829: documents of a "Cambiar forma de pago" on a closed bill, as the tablet writes them, for
the tests and the shared vectors (`build_change_method_vectors.py`)."""

from typing import Any
from uuid import UUID

from pos_documents import CASHIER, MANAGER, SHIFT, TABLE, at, edit, event, line, order, payment, uid

from tamal_contracts import pos as p
from tamal_pos_core.change_method import CHANGE_METHOD_REASON

P1 = uid(6, 1)


def closed_paid(
    n: int = 1,
    *,
    method: str = "cash",
    price: int = 10000,
    tip: int = 1000,
    by: UUID = CASHIER,
    into: UUID = SHIFT,
    table: UUID | None = None,
    at_table: bool = False,
) -> p.Order:
    """A bill of one dish paid in full by one payment (`uid(6, n)`) at t=5 and closed at t=10."""
    base = order([line(n, price)], id=uid(9, n), folio=f"A-{n:04d}", table_id=table)
    paid = payment(n, base.totals.total, t=5, method=method, tip=tip, shift_id=into)
    update: dict[str, Any] = {"created_by": by, "at_table": at_table}
    if method == "cash":
        update |= {"tendered": base.totals.total + tip, "change": 0}
    return edit(
        base,
        10,
        payments=[paid.model_copy(update=update)],
        status=p.OrderStatus.closed,
        closed_at=at(10),
        events=[event(n, "closed", t=10)],
    )


def changed(
    doc: p.Order,
    paid: UUID = P1,
    *,
    t: float = 20,
    method: str = "card",
    n: int = 5,
    device: int = 1,
    by: UUID = CASHIER,
    authorized_by: UUID | None = MANAGER,
    reason: str = CHANGE_METHOD_REASON,
    into: UUID | None = None,
    **new: Any,
) -> p.Order:
    """`doc` with `paid` changed to `method` at second `t` on `device`: its reversal and the new
    payment `uid(6, n, device)` into `into` (the old one's drawer when None), dated the old one's
    `created_at`; `new` overrides fields of the new payment."""
    old = next(x for x in doc.payments if x.id == paid)
    back = p.PaymentReversal(
        at=at(t), by=by, authorized_by=authorized_by, reason_code=reason,
        device_id=UUID(int=20 + device),
    )  # fmt: skip
    fields: dict[str, Any] = {
        "id": uid(6, n, device),
        "check_id": old.check_id,
        "shift_id": old.shift_id if into is None else into,
        "method": p.PaymentMethod(method),
        "amount": old.amount,
        "tip": old.tip,
        "created_at": old.created_at,
        "created_by": by,
        "device_id": UUID(int=20 + device),
        "replaces_payment_id": old.id,
    }
    if method == "cash":
        fields |= {"tendered": old.amount + old.tip, "change": 0}
    replacement = p.Payment.model_validate(fields | new)
    payments = [
        x.model_copy(update={"reversal": back}) if x.id == paid else x for x in doc.payments
    ]
    return edit(doc, t, payments=[*payments, replacement])


__all__ = ["P1", "TABLE", "changed", "closed_paid"]
