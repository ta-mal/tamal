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
"""

from collections.abc import Callable, Collection, Iterable, Mapping
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind
from tamal_pos_core.identity import Act


def unproven_events(acts: Iterable[Act], proven: Callable[[Act], bool]) -> frozenset[UUID]:
    """The ids of the events among the acts (`identity.new_acts_of_order`: subject "event") that
    `proven` does not pass. An id a push names twice is unproven if any copy is."""
    return frozenset(
        act.subject_id
        for act in acts
        if act.subject == "event" and act.subject_id is not None and not proven(act)
    )


# TODO: #1580 item 4 (threat model): the vouch's proof does not sign `data.event_id`, and a
# modified tablet can brute-force a PIN offline (contract 5.7); record the limit or go further.
def unvouched_vouches(
    stored: Order | None, merged: Order, staff: Mapping[UUID, Collection[Permission]] | None
) -> frozenset[UUID]:
    """#1580 (proposed): the new `event_vouched` events whose `authorized_by` is missing or does
    not hold `pos.void` in `staff` (the server's list when the vouch arrives). The server marks
    them like an unproven event, so no device counts them. None when the staff is not known, as
    every permission check."""
    if staff is None:
        return frozenset()
    held = {event.id for event in stored.events} if stored is not None else set()
    return frozenset(
        event.id
        for event in merged.events
        if event.kind is OrderEventKind.event_vouched
        and event.id not in held
        and (
            event.authorized_by is None
            or Permission.pos_void not in staff.get(event.authorized_by, ())
        )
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
) -> Order:
    """Each event the server did not hold gets its mark from this push (`unproven`, and a vouch
    `staff` shows no `pos.void` behind: `unvouched_vouches`), whatever the device wrote; each
    event it held keeps its own."""
    unproven = unproven | unvouched_vouches(stored, merged, staff)
    held = {event.id for event in stored.events} if stored is not None else set()
    events = [
        event
        if event.id in held or event.unproven == (event.id in unproven)
        else event.model_copy(update={"unproven": event.id in unproven})
        for event in merged.events
    ]
    return merged.model_copy(update={"events": events})
