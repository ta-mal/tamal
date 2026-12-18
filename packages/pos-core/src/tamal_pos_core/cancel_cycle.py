"""Which cycle of an order a manager's cancel or reopening belongs to (#1088, #1090).

An order's cycle is its `reopen_count`: 0 until the first reopening, 1 after it, and so on.
Since v0.57.0 (#1090, proposed) a `cancelled` event carries in `data.cycle` the cycle it ends
and a `reopened` event the cycle it starts, and the manager's PIN proof of either signs that
number (`tamal_contracts.pin.event_authorization_message`). So a cancel approved for one cycle
never covers a later cancel, whatever the devices' clocks say.
"""

import datetime as dt

from tamal_contracts.common import MAX_COUNT
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderStatus


def event_cycle(event: OrderEvent) -> int | None:
    """The cycle an event names in `data.cycle`: a whole number from 0 to `MAX_COUNT`. Anything
    else (missing, a text, a fraction, true or false) is no cycle: an old tablet's event."""
    cycle = event.data.get("cycle")
    if type(cycle) is not int or not 0 <= cycle <= MAX_COUNT:
        return None
    return cycle


def came_to_nothing(order: Order) -> bool:
    """No station received a dish of the order and nobody paid (a payment later reversed
    counts): cancelling it takes nothing back and needs nobody's permission. A `sent` event
    counts as something sent even when no line carries a `sent_at` (#1090)."""
    if order.payments or any(line.sent_at is not None for line in order.lines):
        return False
    return not any(event.kind is OrderEventKind.sent for event in order.events)


def current_cycle(order: Order) -> int:
    """The cycle the order is in: its `reopen_count`, or the highest cycle a `reopened` event
    started if that is higher. A document that counts fewer reopenings than its own events say
    (a lowered count, or an offline push that left it behind) is read at the events' cycle."""
    started = (event_cycle(e) for e in order.events if e.kind is OrderEventKind.reopened)
    return max([order.reopen_count, *(c for c in started if c is not None)])


def cancelled_with_no_event(order: Order) -> bool:
    """#1088, #1090 (proposed): the order stands cancelled after something came of it (a line
    sent, a `sent` event or a payment) and no `cancelled` event of its current cycle names who
    cancelled it, so nobody's `pos.void` can be checked.

    A `cancelled` event counts when its `data.cycle` is the order's current cycle
    (`current_cycle`); whether its `by` or `authorized_by` holds `pos.void` is the permission
    check's. An event is never rewritten, so the cycle it was stored with stays. A manager's
    approval (`authorized_by`) signs the cycle in its proof (`identity`), so no device clock is
    read for it: a cancel stamped ahead, a reopening stamped before an earlier cancel, a fast
    clock and a merge with no arrival time all end the same.

    Clocks still bound what nobody signed (the #1089 floor, strict): a cancel with no
    `authorized_by` (a person cancelling on their own PIN session, whose cycle no proof signs,
    and which a modified tablet could stamp back into an old session of theirs) counts only
    when stamped later than every `reopened` event; and an old tablet's `reopened` event (no
    cycle) cannot be placed in a cycle, so every counting cancel must be stamped later than it.
    An old tablet's `cancelled` event (no cycle) never counts: its cancel of a sent check is
    held for a manager. A held cancel is stored, never refused. Reads the merged document, so
    any order of arrival ends the same, and a late event clears it."""
    if order.status is not OrderStatus.cancelled or came_to_nothing(order):
        return False
    cycle = current_cycle(order)
    reopenings = [e for e in order.events if e.kind is OrderEventKind.reopened]
    legacy = [e.at for e in reopenings if event_cycle(e) is None]
    signed_floor = _latest(legacy)
    unsigned_floor = _latest([e.at for e in reopenings])
    return not any(
        e.kind is OrderEventKind.cancelled
        and event_cycle(e) == cycle
        and _after(e.at, signed_floor if e.authorized_by is not None else unsigned_floor)
        for e in order.events
    )


def _latest(instants: list[dt.datetime]) -> dt.datetime | None:
    return max(instants) if instants else None


def _after(at: dt.datetime, floor: dt.datetime | None) -> bool:
    return floor is None or at > floor
