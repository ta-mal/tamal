"""#1658 (proposed, recommended default, waiter loop r20): a "Listo" taken back on Cocina.

A Cocina screen's "Listo" adds a `kitchen_ready` event naming a ticket's lines (TM-1407). "Volver
a cocina" on a ticket of its "Listas" adds a `kitchen_recalled` event naming, by id, the
`kitchen_ready` events it takes back (`data.event_ids`). Events are a union by id (`merge`) and
never rewritten: the "Listo" stays as it was and only stops counting. A line is ready while some
"Listo" that counts and no counted recall names, names it; a later "Listo" is a new event and
counts. Nothing here reads a clock, so any number of devices end the same in any order of arrival.

Which events count is "Listo"'s rule (#1571, #1575, #1580), for the recall too: not one the server
marked `unproven` unless a manager vouched for it, nor one by a person the staff list shows
without `pos.kitchen`; a person the list no longer has (a cook who left) still counts. The
tablet's twin is `apps/app/src/local/kitchenRecall.ts`, held to this by
`vectors/kitchen_recall.json`.
"""

from collections.abc import Collection, Mapping
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind
from tamal_pos_core.event_proofs import counts, vouched_events
from tamal_pos_core.served import line_ids_of

Staff = Mapping[UUID, Collection[Permission]]


def _counts(event: OrderEvent, staff: Staff, vouched: frozenset[UUID]) -> bool:
    """A kitchen "Listo" or recall counts as the screens weigh it (the tablet's `marksReady`)."""
    if not counts(event, vouched):
        return False
    held = staff.get(event.by)
    return held is None or Permission.pos_kitchen in held


def _named(raw: object) -> set[UUID]:
    """The event ids a recall names, each only in its canonical spelling (as a tablet compares)."""
    if not isinstance(raw, list):
        return set()
    found: set[UUID] = set()
    for each in raw:
        if not isinstance(each, str):
            continue
        try:
            target = UUID(each)
        except ValueError:
            continue
        if str(target) == each:
            found.add(target)
    return found


def recalled_ready_events(order: Order, *, staff: Staff) -> frozenset[UUID]:
    """The counted `kitchen_ready` events of the order a counted `kitchen_recalled` takes back.
    Pass the current staff list, the one the tablets get."""
    vouched = vouched_events(order)
    ready = {
        event.id
        for event in order.events
        if event.kind is OrderEventKind.kitchen_ready and _counts(event, staff, vouched)
    }
    named: set[UUID] = set()
    for event in order.events:
        if event.kind is OrderEventKind.kitchen_recalled and _counts(event, staff, vouched):
            named |= _named(event.data.get("event_ids"))
    return frozenset(ready & named)


def kitchen_ready_lines(order: Order, *, staff: Staff, canonical: bool = False) -> frozenset[UUID]:
    """The lines some counted `kitchen_ready` names that no counted recall took back. With
    `canonical` (#1673), a line counts only when named in its canonical spelling, as the tablet
    compares the string."""
    vouched = vouched_events(order)
    recalled = recalled_ready_events(order, staff=staff)
    found: set[UUID] = set()
    for event in order.events:
        if event.kind is not OrderEventKind.kitchen_ready or event.id in recalled:
            continue
        if _counts(event, staff, vouched):
            raw = event.data.get("line_ids")
            found.update(_named(raw) if canonical else line_ids_of(raw))
    return frozenset(found)


def kitchen_ready_remakes(order: Order, *, staff: Staff) -> frozenset[UUID]:
    """#1597, #1673: the remakes (`line_remade` event ids) some counted `kitchen_ready` names in
    `remake_ids` that no counted recall took back: their REHACER ticket was marked Listo. Only
    the canonical spelling counts, as the tablet compares the string."""
    vouched = vouched_events(order)
    recalled = recalled_ready_events(order, staff=staff)
    found: set[UUID] = set()
    for event in order.events:
        if event.kind is not OrderEventKind.kitchen_ready or event.id in recalled:
            continue
        if _counts(event, staff, vouched):
            found |= _named(event.data.get("remake_ids"))
    return frozenset(found)
