"""Which cycle of an order a manager's cancel or reopening belongs to (#1088, #1090).

An order's cycle is its `reopen_count`: 0 until the first reopening, 1 after it, and so on.
Since v0.57.0 (#1090, proposed) a `cancelled` event carries in `data.cycle` the cycle it ends
and a `reopened` event the cycle it starts, and the manager's PIN proof of either signs that
number (`tamal_contracts.pin.event_authorization_message`). So a cancel approved for one cycle
never covers a later cancel, whatever the devices' clocks say.
"""

import datetime as dt
from collections.abc import Collection, Mapping
from uuid import UUID

from tamal_contracts.common import MAX_COUNT
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderStatus, SyncFlag
from tamal_pos_core.qr import qr_facts

Staff = Mapping[UUID, Collection[Permission]]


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


def cancelled_with_no_event(order: Order, staff: Staff | None) -> bool:
    """#1088, #1090 (proposed): the order stands cancelled after something came of it (a line
    sent, a `sent` event or a payment) and no `cancelled` event of its current cycle names who
    cancelled it, so nobody's `pos.void` can be checked.

    A manager's approval of a cancel (`authorized_by` holds `pos.void` in `staff`) signs its
    cycle in the PIN proof (`identity`): such an event counts when its `data.cycle` is the
    order's current cycle (`current_cycle`), with no device clock, so a cancel stamped ahead, a
    reopening stamped before an earlier cancel, a fast clock and a merge with no arrival time
    all end the same. An event is never rewritten, so the cycle it was stored with stays.

    A cancel nobody with `pos.void` approved (no `authorized_by`, someone without `pos.void`,
    or no staff list to tell) has a cycle no such proof signs, and a modified tablet can stamp a
    person's own act back into an old PIN session of theirs (#1092), before a reopening. So it
    counts only while the order was never reopened (cycle 0, no `reopened` event): after a
    reopening only a manager's approval covers a cancel. Whether its `by` holds `pos.void` stays
    the permission check's. An old tablet's `cancelled` event (no cycle) never counts, and its
    `reopened` event (no cycle) cannot be placed in a cycle, so an approved cancel must also be
    stamped later than it (the #1089 floor, strict). A held cancel is stored, never refused.
    Reads the merged document, so any order of arrival ends the same; a late event clears it."""
    if order.status is not OrderStatus.cancelled or came_to_nothing(order):
        return False
    cycle = current_cycle(order)
    reopenings = [e for e in order.events if e.kind is OrderEventKind.reopened]
    floor = _latest([e.at for e in reopenings if event_cycle(e) is None])

    def covers(e: OrderEvent) -> bool:
        if e.kind is not OrderEventKind.cancelled or event_cycle(e) != cycle:
            return False
        if _approved(e, staff):
            return floor is None or e.at > floor
        return cycle == 0 and not reopenings

    return not any(covers(e) for e in order.events)


def approver_lost_void(stored: Order | None, merged: Order, staff: Staff | None) -> bool:
    """#1094 (proposed): the cancel is held only because a manager who approved it no longer
    holds `pos.void` in `staff`. The stored order was a cancelled one, flagged for no unchecked
    proof (the server checked its events' proofs when they arrived, and `identity_unverified`
    is sticky), and its own events, if their approvers held `pos.void`, would cover the cancel.
    Then `permission_missing` alone holds it, and ends when the permission comes back; the
    sticky `identity_unverified` is for a proof that never checked."""
    if stored is None or staff is None or stored.status is not OrderStatus.cancelled:
        return False
    if SyncFlag.identity_unverified in stored.flags:
        return False
    # A later reopening changes the cycle the stored events are read against: any order of
    # arrival must end the same, so the sticky flag is only dropped when the cycle is the same.
    if current_cycle(stored) != current_cycle(merged):
        return False
    # A cancel of a check nothing came of was stored clean with nobody's approval: a dish sent
    # later does not make the stored events an approval that was ever checked.
    if came_to_nothing(stored):
        return False
    # Only a push that brings no new event qualifies: a new `reopened` event (or any event) can
    # change which cycle or floor the stored cancel is read against, and a later arrival must
    # end like all in one push.
    held = {e.id for e in stored.events}
    if any(e.id not in held for e in merged.events):
        return False
    # A payment that came after the cancel was stored (a device's, or a QR payment the server
    # made with no proof check) makes something of the check the stored approval never covered.
    paid = {p.id for p in stored.payments}
    if any(p.id not in paid for p in merged.payments) or qr_facts(stored):
        return False
    trusting = {
        **staff,
        **{e.authorized_by: [Permission.pos_void] for e in merged.events if e.authorized_by},
    }
    return not cancelled_with_no_event(merged, trusting)


def _approved(event: OrderEvent, staff: Staff | None) -> bool:
    who = event.authorized_by
    return who is not None and staff is not None and Permission.pos_void in staff.get(who, ())


def _latest(instants: list[dt.datetime]) -> dt.datetime | None:
    return max(instants) if instants else None
