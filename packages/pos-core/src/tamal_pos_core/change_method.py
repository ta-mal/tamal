"""#1829 (proposed, recommended default "cambiar-forma-de-pago", waiter loop r51): "Cambiar forma
de pago" on a closed bill, with one manager's PIN and no reopening.

The tablet adds two facts at one instant, never rewriting any (contract section 5.15):

- the payment's `reversal`, with the reason `change_method` and a manager in `authorized_by`
  (the PIN proof is the usual reversal proof, `pin.authorization_message(..., "reversal", ...)`);
- a new payment of the same check, `amount` and `tip`, with another method, that names the one it
  replaces (`Payment.replaces_payment_id`), dated the reversal's `at` and taken by its `by`.

A change that is whole in that sense is not a payment reversed while the bill stood closed (#831,
`flags.reversed_while_closed`); anything short of it still is, and is stored and flagged. The PIN
is always a manager's: a `change_method` reversal needs an `authorized_by` who holds `pos.void`
(`flags._order_has_permissions`). The money needs no rule of its own: the reversed payment leaves
the drawer, the waiter's hand-in and the corte as any reversal does (#1824's rules for a waiter's
cash at the table), and the new one counts as any payment. Read from the document alone, so any
order of arrival ends the same; the tablet reads the same pairs (`changeMethod.ts`, vectors
`change_method.json`).
"""

from uuid import UUID

from tamal_contracts.pos import Order, PaymentMethod

CHANGE_METHOD_REASON = "change_method"
"""The reason code of a reversal that is the first half of a change of method."""


def changed_payments(order: Order) -> frozenset[UUID]:
    """The payments of `order` changed to another method by a whole "Cambiar forma de pago": a
    payment of the order names it (`replaces_payment_id`), with the same check, amount and tip and
    another method (neither a QR payment, whose money only a refund moves), dated its reversal's
    `at` and taken by its `by`, and that reversal has the reason `change_method`. Who allowed it is
    not read here (`flags` checks the permission)."""
    by_id = {payment.id: payment for payment in order.payments}
    found: set[UUID] = set()
    for new in order.payments:
        old = by_id.get(new.replaces_payment_id) if new.replaces_payment_id is not None else None
        if old is None or old.id == new.id:
            continue
        back = old.reversal
        if back is None or back.reason_code != CHANGE_METHOD_REASON:
            continue
        if (new.check_id, new.amount, new.tip) != (old.check_id, old.amount, old.tip):
            continue
        if new.method == old.method or PaymentMethod.qr in (new.method, old.method):
            continue
        if new.created_at != back.at or new.created_by != back.by:
            continue
        found.add(old.id)
    return frozenset(found)
