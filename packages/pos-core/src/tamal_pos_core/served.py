"""#1543 (proposed): which dishes of an order went to the table, and since when.

A waiter's tap on a tile's "Lista para servir" adds a `served` event naming the lines
(`data.line_ids`). Events are a union by id (`merge`), never rewritten, so every device ends with
the same events whatever the order they arrive in. A line is served from the earliest `served`
event that names it (set once: the earliest wins), and nothing un-serves it, so two tablets that
both tap it end with the same answer.
"""

from uuid import UUID

from pydantic import AwareDatetime

from tamal_contracts.pos import Order, OrderEventKind
from tamal_pos_core.event_proofs import counts, vouched_events


def line_ids_of(raw: object) -> list[UUID]:
    """The ids an event's `line_ids` names; anything that is not a line id is skipped."""
    if not isinstance(raw, list):
        return []
    found: list[UUID] = []
    for each in raw:
        if not isinstance(each, str):
            continue
        try:
            found.append(UUID(each))
        except ValueError:
            continue
    return found


def served_at(order: Order) -> dict[UUID, AwareDatetime]:
    """Each served line of the order, with the instant of the earliest `served` event naming it.
    #1580 (proposed): not one the server marked `unproven` (`event_proofs`), unless a manager
    vouched for it, as the floor's tile reads it."""
    served: dict[UUID, AwareDatetime] = {}
    vouched = vouched_events(order)
    for event in order.events:
        if event.kind is not OrderEventKind.served or not counts(event, vouched):
            continue
        for line_id in line_ids_of(event.data.get("line_ids")):
            earlier = served.get(line_id)
            if earlier is None or event.at < earlier:
                served[line_id] = event.at
    return served
