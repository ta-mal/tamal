"""#1575 (proposed): the server's mark on each order event whose person it could not prove.

A device says who did each thing; the server checks, when a push brings an event it has not
seen, that its person (`by`) had a PIN session on the device that pushed it, and that the proof
of its `authorized_by` checks (`identity.all_proven`, contract section 5.7). An event that fails is
stored like everything else, never refused, and the order is flagged `identity_unverified` as
before. The flag is the order's; `OrderEvent.unproven` says which event it was, so a screen can
skip a forged cook's "Listo" or "Revisado" and still count the real ones.

The mark is the server's, like `flags`: what a device writes is ignored. It is set when the event
first arrives and never changes after (the merge keeps the event the server holds), so whatever
the order of arrival every device ends with the same marks. Pure: no clock, no database.

#1580 (proposed): a mark never changes, but a manager can vouch for the event: an `event_vouched`
event naming it (`data.event_id`), with the manager's PIN proof in `authorized_by`. That is a new
fact, added by id like any event; it counts when the server proved it (its own mark is false) and
its `authorized_by` held `pos.void` when it arrived (`unvouched_vouches` marks it otherwise).

#1602 (proposed): a hand-over made by someone who is neither its giver, its receiver nor a
manager is marked the same way (`unbacked_hand_overs`), so it moves no tip.
"""

import datetime as dt
from collections.abc import Callable, Collection, Iterable, Mapping
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind
from tamal_pos_core.change_fix import unbacked_change_fixes
from tamal_pos_core.identity import Act


def unproven_events(acts: Iterable[Act], proven: Callable[[Act], bool]) -> frozenset[UUID]:
    """The ids of the events among the acts (`identity.new_acts_of_order`: subject "event") that
    `proven` does not pass. An id a push names twice is unproven if any copy is."""
    return frozenset(
        act.subject_id
        for act in acts
        if act.subject == "event" and act.subject_id is not None and not proven(act)
    )


MANAGER_EVENTS = frozenset({OrderEventKind.event_vouched, OrderEventKind.dish_refunded})
"""The events whose `authorized_by` needs `pos.void` every time (`flags`): marked without it."""


# TODO: #1580 item 4 (threat model): the vouch's proof does not sign `data.event_id`, and a
# modified tablet can brute-force a PIN offline (contract 5.7); record the limit or go further.
def unvouched_vouches(
    stored: Order | None, merged: Order, staff: Mapping[UUID, Collection[Permission]] | None
) -> frozenset[UUID]:
    """#1580 (proposed): the new `event_vouched` events whose `authorized_by` is missing or does
    not hold `pos.void` in `staff` (the server's list when the vouch arrives). The server marks
    them like an unproven event, so no device counts them. None when the staff is not known, as
    every permission check.

    #1689 (proposed): a new `dish_refunded` is marked the same way, so its corte row says
    `unverified` (`DishRefund.unverified`); the refund still counts as given."""
    if staff is None:
        return frozenset()
    held = {event.id for event in stored.events} if stored is not None else set()
    return frozenset(
        event.id
        for event in merged.events
        if event.kind in MANAGER_EVENTS
        and event.id not in held
        and (
            event.authorized_by is None
            or Permission.pos_void not in staff.get(event.authorized_by, ())
        )
    )


def unbacked_kitchen_allowances(
    stored: Order | None, merged: Order, staff: Mapping[UUID, Collection[Permission]] | None
) -> frozenset[UUID]:
    """#1837 (proposed): the new `kitchen_closed_allowed` events with no `authorized_by`, or (when
    the staff is known) whose `authorized_by` does not hold `pos.sold_out` as it arrives. The
    server marks them like an unproven event, so they let no dish past a closed kitchen."""
    held = {event.id for event in stored.events} if stored is not None else set()
    return frozenset(
        event.id
        for event in merged.events
        if event.kind is OrderEventKind.kitchen_closed_allowed
        and event.id not in held
        and (
            event.authorized_by is None
            or (
                staff is not None
                and Permission.pos_sold_out not in staff.get(event.authorized_by, ())
            )
        )
    )


def unbacked_hand_overs(
    stored: Order | None, merged: Order, staff: Mapping[UUID, Collection[Permission]] | None
) -> frozenset[UUID]:
    """#1602 (proposed): the new hand-overs (`waiter_changed`) whose maker (`by`) is neither
    their giver (`data.from`) nor their receiver (`data.to`), when neither `by` nor
    `authorized_by` holds `pos.reopen` in `staff` (the server's list as it arrives). The server
    marks them like an event it could not prove, so none counts toward who held the table
    (`hand_overs.counted_hand_overs`). None when the staff is not known, as every permission
    check. Handing a table over stays open to anyone with `pos.sell` (#170): the mark only
    changes whose tips are whose."""
    if staff is None:
        return frozenset()
    held = {event.id for event in stored.events} if stored is not None else set()

    def manager(who: UUID | None) -> bool:
        return who is not None and Permission.pos_reopen in staff.get(who, ())

    return frozenset(
        event.id
        for event in merged.events
        if event.kind is OrderEventKind.waiter_changed
        and event.id not in held
        and str(event.by) not in (event.data.get("from"), event.data.get("to"))
        and not manager(event.by)
        and not manager(event.authorized_by)
    )


_AHEAD_MARKED = frozenset({OrderEventKind.waiter_changed, OrderEventKind.change_corrected})


def ahead_hand_overs(
    stored: Order | None, merged: Order, received_at: dt.datetime | None, tolerance: dt.timedelta
) -> frozenset[UUID]:
    """#1602 security review (proposed): the new hand-overs dated later than the server's clock
    as the push arrives (`received_at`, the one instant a tablet cannot choose), past the clock
    skew tolerance. No honest tablet writes one; a giver who dates his hand-over hours ahead would
    keep the receiver's tips until then. Marked like an unproven event. None when the server's
    clock is not known. #1810 security review (proposed): a change correction too, since the
    latest one stands (`change_fix.standing_fixes`): a cashier who dates hers ahead would outlast
    a manager's later one."""
    if received_at is None:
        return frozenset()
    held = {event.id for event in stored.events} if stored is not None else set()
    return frozenset(
        event.id
        for event in merged.events
        if event.kind in _AHEAD_MARKED
        and event.id not in held
        and event.at > received_at + tolerance
    )


def vouched_events(order: Order) -> frozenset[UUID]:
    """#1580 (proposed): the ids the order's unmarked `event_vouched` events name (`data.event_id`):
    a marked event among them counts again. The marks are the server's, so every device that
    holds the same events gives the same answer, whatever the order they arrived in."""
    found: set[UUID] = set()
    for event in order.events:
        if event.kind is not OrderEventKind.event_vouched or event.unproven:
            continue
        named = event.data.get("event_id")
        if not isinstance(named, str):
            continue
        try:
            target = UUID(named)
        except ValueError:
            continue
        # Only the canonical spelling (lowercase, hyphens): a tablet compares the string as written.
        if str(target) == named:
            found.add(target)
    return frozenset(found)


def counts(event: OrderEvent, vouched: frozenset[UUID]) -> bool:
    """A kitchen event (or a `served`) counts unless the server marked it and nobody vouched."""
    return not event.unproven or event.id in vouched


def with_event_marks(
    stored: Order | None,
    merged: Order,
    unproven: frozenset[UUID],
    staff: Mapping[UUID, Collection[Permission]] | None = None,
    *,
    received_at: dt.datetime | None = None,
    tolerance: dt.timedelta = dt.timedelta(0),
    closed_shifts: Collection[UUID] = (),
) -> Order:
    """Each event the server did not hold gets its mark from this push (`unproven`, and a vouch
    `staff` shows no `pos.void` behind: `unvouched_vouches`), whatever the device wrote; each
    event it held keeps its own. #1602: and a hand-over by neither end nor a manager
    (`unbacked_hand_overs`), or dated ahead of `received_at` (`ahead_hand_overs`). #1810: and a
    change correction neither the payment's cashier in its open shift nor a manager made
    (`change_fix.unbacked_change_fixes`, with the shifts the server held closed before)."""
    unproven = unproven | unvouched_vouches(stored, merged, staff)
    unproven = unproven | unbacked_hand_overs(stored, merged, staff)
    unproven = unproven | ahead_hand_overs(stored, merged, received_at, tolerance)
    unproven = unproven | unbacked_change_fixes(stored, merged, staff, closed_shifts)
    unproven = unproven | unbacked_kitchen_allowances(stored, merged, staff)  # #1837
    held = {event.id for event in stored.events} if stored is not None else set()
    events = [
        event
        if event.id in held or event.unproven == (event.id in unproven)
        else event.model_copy(update={"unproven": event.id in unproven})
        for event in merged.events
    ]
    return merged.model_copy(update={"events": events})
