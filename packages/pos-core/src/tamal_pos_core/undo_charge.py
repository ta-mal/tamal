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
  after the payment (never before it), and the bill closed (a `closed` event or `closed_at`)
  from `CLOSE_SLACK` before the payment up to the reversal: a part payment's reversal is not an
  undo, and neither is one after an earlier cycle's close;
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
CLOSE_SLACK = dt.timedelta(seconds=5)
"""The bill's close may be stamped a little before its last payment (two tablets' clocks)."""


@dataclass(frozen=True, slots=True)
class UndoCharge:
    """What an undo exempts: these payments' reversals and these `reopened` events."""

    payments: frozenset[UUID] = frozenset()
    events: frozenset[UUID] = frozenset()


def undo_charge_of(order: Order) -> UndoCharge:
    """The acts of `order` (as merged now) that are a charger's undo; empty when none."""
    closes = [e.at for e in order.events if e.kind is OrderEventKind.closed]
    if order.closed_at is not None:
        closes.append(order.closed_at)
    payments: set[UUID] = set()
    events: set[UUID] = set()
    for payment in order.payments:
        back = payment.reversal
        if not (
            back is not None
            and back.reason_code == UNDO_CHARGE_REASON
            and back.authorized_by is None
            and payment.method is PaymentMethod.cash
            and back.by == payment.created_by
            and dt.timedelta(0) <= back.at - payment.created_at <= WINDOW
            # The undo of a payment that closed the bill: a close of this payment's own moment
            # (an earlier cycle's close does not count): a part payment's reversal keeps the rule.
            and any(payment.created_at - CLOSE_SLACK <= close <= back.at for close in closes)
        ):
            continue
        # Both acts or neither: the reversal needs its own `reopened` event, and vice versa.
        paired = {
            event.id
            for event in order.events
            if event.kind is OrderEventKind.reopened
            and event.reason_code == UNDO_CHARGE_REASON
            and event.authorized_by is None
            and event.by == back.by
            and event.at == back.at
            and event.data.get("payment_id") == str(payment.id)
        }
        if paired:
            payments.add(payment.id)
            events |= paired
    return UndoCharge(payments=frozenset(payments), events=frozenset(events))
