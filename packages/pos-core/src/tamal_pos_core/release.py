"""A table released when its bill came to nothing (#1922, proposed, recommended default (waiter
loop r74) "liberar-mesa"; contract 03 section 5.1 rule 3 and section 5.2 `sync_conflict`).

When the last unsent dish of a bill nothing came of is taken off (nothing sent, nothing paid),
the tablet frees the table with the bill's existing `cancelled` event, which such a bill needs
nobody's permission for, marked `data.released: true`. Nothing new about the status: it only
moves forward, so the release stands whatever else arrives. A line another tablet added or sent
meanwhile is kept by id like any line, and the order is stored and held `sync_conflict` so a
person sees the dish the release never saw; it is never refused. Reads the merged document, so
any order of arrival ends the same.
"""

from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderStatus
from tamal_pos_core.cancel_cycle import current_cycle, event_cycle
from tamal_pos_core.line_hold import counts

RELEASED = "released"
"""The key of `OrderEvent.data` that marks a `cancelled` event as a table released."""


def is_release(event: OrderEvent) -> bool:
    """A `cancelled` event the tablet made to free a table whose bill came to nothing: marked
    `data.released` true and approved by nobody (a manager's cancel is a person's own)."""
    return (
        event.kind is OrderEventKind.cancelled
        and event.data.get(RELEASED) is True
        and event.authorized_by is None
    )


def released_over_a_line(order: Order) -> bool:
    """The order stands cancelled by a release of its current cycle, and a line is on it (not
    taken off, not replaced): another tablet added or sent it where the releasing tablet saw no
    dish. A person's own cancel of the same cycle (a release is never one) leaves its unsent
    dishes on the bill on purpose, so with one there is nothing to look at. An old tablet's
    cancel with no cycle counts as a person's own."""
    if order.status is not OrderStatus.cancelled:
        return False
    cycle = current_cycle(order)
    standing = [
        e
        for e in order.events
        if e.kind is OrderEventKind.cancelled and event_cycle(e) in (cycle, None)
    ]
    if not standing or not all(is_release(e) for e in standing):
        return False
    return any(counts(line) for line in order.lines)
