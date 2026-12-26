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
"""

from collections.abc import Callable, Iterable
from uuid import UUID

from tamal_contracts.pos import Order
from tamal_pos_core.identity import Act


def unproven_events(acts: Iterable[Act], proven: Callable[[Act], bool]) -> frozenset[UUID]:
    """The ids of the events among the acts (`identity.new_acts_of_order`: subject "event") that
    `proven` does not pass. An id a push names twice is unproven if any copy is."""
    return frozenset(
        act.subject_id
        for act in acts
        if act.subject == "event" and act.subject_id is not None and not proven(act)
    )


# TODO: #1580 a mark set on an honest late event stays for good (no manager can clear it).
def with_event_marks(stored: Order | None, merged: Order, unproven: frozenset[UUID]) -> Order:
    """Each event the server did not hold gets its mark from this push (`unproven`), whatever the
    device wrote; each event it held keeps its own."""
    held = {event.id for event in stored.events} if stored is not None else set()
    events = [
        event
        if event.id in held or event.unproven == (event.id in unproven)
        else event.model_copy(update={"unproven": event.id in unproven})
        for event in merged.events
    ]
    return merged.model_copy(update={"events": events})
