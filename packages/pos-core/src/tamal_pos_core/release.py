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
from tamal_pos_core.cancel_cycle import came_to_nothing, current_cycle, event_cycle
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


def stands_released(order: Order) -> bool:
    """The order stands cancelled by releases only: every `cancelled` event of its current cycle
    (or with no cycle: an old tablet's, counted as a person's own) is a release."""
    if order.status is not OrderStatus.cancelled:
        return False
    cycle = current_cycle(order)
    standing = [
        e
        for e in order.events
        if e.kind is OrderEventKind.cancelled and event_cycle(e) in (cycle, None)
    ]
    return bool(standing) and all(is_release(e) for e in standing)


def released_over_a_line(order: Order) -> bool:
    """The order stands cancelled by a release of its current cycle, and a line is on it (not
    taken off, not replaced): another tablet added or sent it where the releasing tablet saw no
    dish. A person's own cancel of the same cycle (a release is never one) leaves its unsent
    dishes on the bill on purpose, so with one there is nothing to look at."""
    # TODO: #1971 a $0.00 close (#1854) racing a release ends closed with no dish and no flag
    return stands_released(order) and any(counts(line) for line in order.lines)


def released_to_nothing(order: Order) -> bool:
    """A released table nothing came of: released, no dish on the bill, nothing ever sent and no
    payment at all. The corte and the day's sales count it as no ticket (no "Cuentas canceladas"),
    like a merged-away bill with nothing on it: a dish put on the wrong table and taken back is
    no cancel for the owner to look into. Anything another tablet added, sent or charged makes it
    a ticket again."""
    return (
        stands_released(order)
        and came_to_nothing(order)
        and not any(counts(line) for line in order.lines)
    )
