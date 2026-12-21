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
- a payment that stayed open (a part payment, a split part with others still owing; TM-1319,
  every payment) is undone by the reversal alone: the bill needs no reopening;
- a payment that closed the bill (a `closed` event or `closed_at` from `CLOSE_SLACK` before the
  payment up to the reversal, with no reopening between that close and the payment; an earlier
  cycle's close does not count) is the newest payment of the bill (none taken from its moment
  up to the reversal; a payment after the undo is a new charge), and its `reopened` event has
  the same reason, no `authorized_by`, the same person, the same instant, and names the
  payment in `data.payment_id`; each of the two acts is exempt only with the other.

`WINDOW` is wider than the tablet's `UI_WINDOW` so a slow tap or a slow disk never turns an
honest undo into a flag. The marks are the tablet's word, like every fact; what the server
checks is what they exempt: one's own whole cash payment, seconds old.
"""

import datetime as dt
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, PaymentMethod
from tamal_pos_core.context import PushContext

UNDO_CHARGE_REASON = "undo_charge"
UI_WINDOW = dt.timedelta(seconds=10)
WINDOW = dt.timedelta(seconds=30)
CLOSE_SLACK = dt.timedelta(seconds=5)
"""The bill's close may be stamped a little before its last payment (two tablets' clocks)."""


RECEIPT_BOUND = dt.timedelta(seconds=60)
"""#1334: a reversal that follows a payment the server already stored is exempt only when the
server received it at most this long after it received the payment (the server's clock, not
the tablet's)."""


def late_undo(stored: Order | None, merged: Order, ctx: PushContext) -> bool:
    """#1334 (proposed, recommended default): `merged` brings a no-PIN `undo_charge` reversal
    the server received too long after the payment. The dates on the reversal are the tablet's
    word; the server's own receipt of the payment and of the reversal is not. A payment that
    arrives in the same push as its reversal (offline) has no earlier receipt: the tablet's
    dates, at most `WINDOW` apart, are all there is, as before. No server clock (`received_at`
    None): not asked. No receipt of a stored payment: not vouched for."""
    if ctx.received_at is None:
        return False
    held = {payment.id: payment for payment in stored.payments} if stored is not None else {}
    for payment in merged.payments:
        back = payment.reversal
        if back is None or back.reason_code != UNDO_CHARGE_REASON or back.authorized_by is not None:
            continue
        known = held.get(payment.id)
        if known is None or known.reversal == back:  # same push, or judged when it arrived
            continue
        receipt = ctx.payments_received.get(payment.id)
        if receipt is None or ctx.received_at - receipt > RECEIPT_BOUND:
            return True
    return False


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
    reopenings = [e for e in order.events if e.kind is OrderEventKind.reopened]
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
        ):
            continue
        # Both acts or neither: the reversal needs its own `reopened` event, and vice versa.
        paired = {
            event.id
            for event in reopenings
            if event.reason_code == UNDO_CHARGE_REASON
            and event.authorized_by is None
            and event.by == back.by
            and event.at == back.at
            and event.data.get("payment_id") == str(payment.id)
        }
        # The bill closed at this payment's own moment: from `CLOSE_SLACK` before it up to the
        # reversal, with nothing reopening it in between (an earlier cycle's close, kept on a
        # reopened bill, is not this payment's close; nor is a close that a reopening, such as
        # the undo of the payment that closed it, or a manager's, has since lifted: the bill is
        # open then, so this reversal alone is the undo). The marks are the tablet's word, like
        # every fact: a reversal dated before a later close is read as taken before it.
        closed_with_it = any(
            payment.created_at - CLOSE_SLACK <= close <= back.at
            and not any(
                close <= event.at < back.at or close <= event.at <= payment.created_at
                for event in reopenings
                if event.id not in paired
            )
            for close in closes
        )
        if not closed_with_it:
            # A payment on a bill that stayed open (a part payment, a split part with others still
            # owing): taking it back needs no reopening, so the reversal alone is the undo. A
            # `reopened` event naming it is not part of it and keeps the manager rule.
            payments.add(payment.id)
        elif paired and not any(
            # The payment that closed the bill is the newest of the bill when it is reversed: one
            # taken after it, before the reversal, was not the one that closed it (a payment
            # before the closing one keeps the manager rule). A payment taken after the undo is
            # a new charge and says nothing about this one.
            payment.created_at <= other.created_at <= back.at
            for other in order.payments
            if other.id != payment.id
        ):
            payments.add(payment.id)
            events |= paired
    return UndoCharge(payments=frozenset(payments), events=frozenset(events))
