"""#1287 (proposed, recommended default): "Deshacer cobro" needs no manager's PIN.

After a whole cash payment closes a bill, the person who took it may take it back for a few
seconds (the tablet shows the button for `UI_WINDOW`). The undo is two new facts, never a
delete: the payment's `reversal` with the reason `undo_charge` and no authorizer, and a
`reopened` event of the same instant with the same reason and `data.payment_id`. Reversing a
payment needs `pos.void` and reopening needs `pos.reopen`; the server leaves exactly those two
acts out of the check, and only those, when everything below holds (any other case keeps the
old rule and is stored and flagged `permission_missing`, never refused):

- the payment is cash and was taken by the person who reverses it (`reversal.by`);
- the reversal has the reason `undo_charge`, no `authorized_by`, and is dated at most `WINDOW`
  after the payment (never before it);
- the `reopened` event has the same reason, no `authorized_by`, the same person, the same
  instant, and names the payment in `data.payment_id`.

`WINDOW` is wider than the tablet's `UI_WINDOW` so a slow tap or a slow disk never turns an
honest undo into a flag. The marks are the tablet's word, like every fact; what the server
checks is what they exempt: one's own whole cash payment, seconds old.
"""

import datetime as dt
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, PaymentMethod

UNDO_CHARGE_REASON = "undo_charge"
UI_WINDOW = dt.timedelta(seconds=10)
WINDOW = dt.timedelta(seconds=30)


@dataclass(frozen=True, slots=True)
class UndoCharge:
    """What an undo exempts: these payments' reversals and these `reopened` events."""

    payments: frozenset[UUID] = frozenset()
    events: frozenset[UUID] = frozenset()


def undo_charge_of(order: Order) -> UndoCharge:
    """The acts of `order` (as merged now) that are a charger's undo; empty when none."""
    payments: set[UUID] = set()
    for payment in order.payments:
        back = payment.reversal
        if (
            back is not None
            and back.reason_code == UNDO_CHARGE_REASON
            and back.authorized_by is None
            and payment.method is PaymentMethod.cash
            and back.by == payment.created_by
            and dt.timedelta(0) <= back.at - payment.created_at <= WINDOW
        ):
            payments.add(payment.id)
    events: set[UUID] = set()
    for event in order.events:
        if (
            event.kind is OrderEventKind.reopened
            and event.reason_code == UNDO_CHARGE_REASON
            and event.authorized_by is None
        ):
            for payment in order.payments:
                if (
                    payment.id in payments
                    and payment.reversal is not None
                    and payment.reversal.by == event.by
                    and payment.reversal.at == event.at
                    and event.data.get("payment_id") == str(payment.id)
                ):
                    events.add(event.id)
    return UndoCharge(payments=frozenset(payments), events=frozenset(events))
