"""#1829 (proposed, recommended default "cambiar-forma-de-pago", waiter loop r51): "Cambiar forma
de pago" on a closed bill, with one manager's PIN and no reopening.

The tablet adds two facts, never rewriting any (contract section 5.15):

- the payment's `reversal`, with the reason `change_method` and a manager in `authorized_by`
  (the PIN proof is the usual reversal proof, `pin.authorization_message(..., "reversal", ...)`);
  its `at` and `by` say when and who changed it;
- a new payment of the same check, `amount`, `tip` and drawer (`shift_id`), with another method,
  that names the one it replaces (`Payment.replaces_payment_id`), taken by the reversal's `by`
  and dated the replaced payment's own `created_at` (to the millisecond): the guest paid then,
  so the business day, the waiter who held the table (her tip and sale) and every rule that reads
  when a payment was taken read the same as before the change.

The same drawer: the one that took the money gives it back, so no drawer ends over and another
short; a payment of another register's or an earlier shift's drawer is changed by reopening the
bill, held as before. A change that is whole in that sense is not a payment reversed while the
bill stood closed (#831, `flags.reversed_while_closed`); anything short of it still is, and is
stored and flagged. The PIN is always a manager's: a `change_method` reversal needs an
`authorized_by` who holds `pos.void`, and its `by` `pos.pay` (`flags._order_has_permissions`).
The money needs no rule of its own: the reversed payment leaves the drawer, the waiter's hand-in
and the corte as any reversal does (#1824's rules for a waiter's cash at the table), and the new
one counts as any payment. Read from the document alone, so any order of arrival ends the same;
the tablet reads the same pairs (`changeMethod.ts`, vectors `change_method.json`).
"""

import datetime as dt
from uuid import UUID

from tamal_contracts.pos import Order, Payment, PaymentMethod

CHANGE_METHOD_REASON = "change_method"
"""The reason code of a reversal that is the first half of a change of method."""


def _ms(at: dt.datetime) -> dt.datetime:
    """To the millisecond, as the app's `Date.parse` reads an instant."""
    return at.replace(microsecond=at.microsecond // 1000 * 1000)


def changed_payments(order: Order) -> frozenset[UUID]:
    """The payments of `order` changed to another method by a whole "Cambiar forma de pago": a
    payment of the order names it (`replaces_payment_id`), with the same check, amount, tip and
    drawer (`shift_id`) and another method (neither a QR payment, whose money only a refund
    moves), dated the same millisecond as it and taken by its reversal's `by`, and that reversal
    has the reason `change_method`. Who allowed it is not read here (`flags` checks the
    permission)."""
    return frozenset(old.id for old in change_pairs(order).values())


def change_pairs(order: Order) -> dict[UUID, Payment]:
    """Each whole change's new payment by id, with the payment it replaced (as
    `changed_payments` reads them). Two new payments that both replace one (two tablets
    offline): only the lowest id is its pair, as the tablet's `changedPayments` reads it; the
    other is a payment like any (the check is paid twice and held)."""
    # TODO: #1842 read a change whose replaced payment's tip a payout already paid (flag it)
    by_id = {payment.id: payment for payment in order.payments}
    found: dict[UUID, Payment] = {}
    for new in sorted(order.payments, key=lambda payment: str(payment.id)):
        old = by_id.get(new.replaces_payment_id) if new.replaces_payment_id is not None else None
        if old is None or old.id == new.id:
            continue
        back = old.reversal
        if back is None or back.reason_code != CHANGE_METHOD_REASON:
            continue
        same = (old.check_id, old.amount, old.tip, old.shift_id)
        if (new.check_id, new.amount, new.tip, new.shift_id) != same:
            continue
        if new.method == old.method or PaymentMethod.qr in (new.method, old.method):
            continue
        if _ms(new.created_at) != _ms(old.created_at) or new.created_by != back.by:
            continue
        if any(paired.id == old.id for paired in found.values()):
            continue
        found[new.id] = old
    return found
