"""Which shift an order's sale counts in (contract 03 section 5.5 rules 0 to 2, since v0.10).

Moved here from `tamal_pos_core.shift_report` (#383), which still exports these names, so that
`tamal_pos_core.moved_sales` can decide a sale as the server had it at a shift's count.
"""

import datetime as dt
from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderStatus, Payment, Shift

NO_PAYMENT_DAYS = dt.timedelta(days=1)
"""An order with no payment of a shift of its location is a shift's only when their business
dates are at most this far apart, on either side (contract 03 section 5.5, #378): a shift left
open for days takes none of today's orders, and what the server reads for a report is bounded."""

ENDS = (OrderEventKind.closed, OrderEventKind.cancelled)
"""The events that end an order."""


def first_end_of(order: Order) -> tuple[dt.datetime, UUID, OrderEventKind] | None:
    """`first_end`, with the kind of the end."""
    events = [e for e in order.events if e.kind in ENDS]
    if events:
        first = min(events, key=lambda e: (e.at, e.id))
        return first.at, first.device_id, first.kind
    if order.status is OrderStatus.closed and order.closed_at is not None:
        return order.closed_at, order.device_id, OrderEventKind.closed
    if order.status is OrderStatus.cancelled and order.cancelled_at is not None:
        return order.cancelled_at, order.device_id, OrderEventKind.cancelled
    return None


def first_end(order: Order) -> tuple[dt.datetime, UUID] | None:
    """When the order first ended, and the device that ended it: its earliest `closed` or
    `cancelled` event (then the lowest id); with none, `closed_at` or `cancelled_at` and the
    order's own device. None: it never ended (an open order that was never closed)."""
    ended = first_end_of(order)
    return None if ended is None else (ended[0], ended[1])


def _closing_payment(order: Order, payments: list[Payment], instant: dt.datetime) -> Payment | None:
    """The closing payment when the order first ended at `instant`: of the payments taken by
    then, the latest one not reversed by then, else the latest; by `created_at`, then the
    highest id. With none taken by then, a payment stamped later closed it only when no
    reopen came between (a device clock behind): of those before the first reopen after
    `instant` (all of them, with no reopen). None: the order first ended with no payment
    (review M1 of #377: a later payment after a reopen never moves the sale)."""
    taken = [pay for pay in payments if pay.created_at <= instant]
    if not taken:
        reopens = [e.at for e in order.events if e.kind is OrderEventKind.reopened]
        until = min((t for t in reopens if t > instant), default=instant) if reopens else None
        taken = [pay for pay in payments if until is None or pay.created_at < until]
    if not taken:
        return None
    live = [pay for pay in taken if pay.reversal is None or pay.reversal.at > instant]
    return max(live or taken, key=lambda pay: (pay.created_at, pay.id))


def sale_shift_id(order: Order, shifts: Iterable[Shift]) -> UUID | None:
    """The shift an order's sale counts in (contract 03 section 5.5, since v0.10), decided when
    the order first ended (`first_end`), so a later reopen, refund or payment never moves it:

    1. the shift of its closing payment then (`_closing_payment`), among its payments that
       name a shift of its location in `shifts`; a stray payment is never the closing one
       (#379);
    2. with no closing payment, the shift of its location (among `shifts`) open at that instant,
       of a business date at most a day from the order's on either side (#378): the one opened
       on the device that ended it, else one of the order's own business date, else the one
       opened first (then the lowest id).

    None: an order that never ended (#377), or no such shift."""
    shifts = [s for s in shifts if s.location_id == order.location_id]
    ended = first_end(order)
    if ended is None:
        return None
    instant, device = ended
    known = {s.id for s in shifts}
    # TM-2043: a tip added after the charge (no amount) never closed the bill, whatever its stamp
    paid = [pay for pay in order.payments if pay.shift_id in known and not pay.tip_only]
    closing = _closing_payment(order, paid, instant)
    if closing is not None:
        return closing.shift_id
    open_then = [
        s
        for s in shifts
        if abs(s.business_date - order.business_date) <= NO_PAYMENT_DAYS
        and s.opened_at <= instant
        and (s.close is None or instant <= s.close.at)
    ]
    if not open_then:
        return None
    return min(
        open_then,
        key=lambda s: (
            s.device_id != device,
            s.business_date != order.business_date,
            s.opened_at,
            s.id,
        ),
    ).id
