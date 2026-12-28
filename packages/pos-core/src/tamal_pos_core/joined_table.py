"""TM-1830 (proposed, recommended default, waiter loop r52): a joined table stays taken.

When a bill is joined into another table's, the joined bill's table is still occupied while the
bill that took it in is open (the tablets show it "Unida a Mesa 5"). A tablet that had not heard
of the join may open an order on that table afterwards. The server stores it, never refuses it, and
flags it `sync_conflict` so a manager merges it into the bill or moves it. The flag is worked out
from the server's facts whenever that order is pushed (a push of the other orders does not touch
it), so it goes at the order's next push after it is joined, moved, closed or cancelled, or after
the bill that holds the table closes (the table is then no longer in
`PushContext.joined_tables`).
"""

import datetime as dt
from collections.abc import Iterable, Mapping
from uuid import UUID

from tamal_contracts.pos import Order, OrderStatus

# How many joins a chain (Mesa 7 into Mesa 6, Mesa 6 into Mesa 5) is followed through, at most.
MAX_JOIN_DEPTH = 20


def joined_tables_of(orders: Iterable[Order]) -> dict[UUID, tuple[UUID, dt.datetime]]:
    """The tables a bill took in while it is open, from the orders the server holds: a bill joined
    away (`merged_into_order_id`), directly or through a chain of joins, whose table is not the
    table of the open bill the chain ends at. The instant is the joined bill's `cancelled_at`; two
    bills taking one table keep the earlier. The real API reads the same rows in
    `app.pos_push_context` (rows of kind `joined_table`)."""
    by_id = {o.id: o for o in orders}
    found: dict[UUID, tuple[UUID, dt.datetime]] = {}
    for gone in by_id.values():
        if gone.table_id is None or gone.merged_into_order_id is None or gone.cancelled_at is None:
            continue
        host = by_id.get(gone.merged_into_order_id)
        for _ in range(MAX_JOIN_DEPTH):
            if host is None or host.merged_into_order_id is None:
                break
            host = by_id.get(host.merged_into_order_id)
        else:
            continue  # a chain that does not end (a forged loop)
        if host is None or host.status is not OrderStatus.open or host.table_id == gone.table_id:
            continue
        kept = found.get(gone.table_id)
        if kept is None or gone.cancelled_at < kept[1]:
            found[gone.table_id] = (host.id, gone.cancelled_at)
    return found


def on_joined_table(
    order: Order,
    joined: Mapping[UUID, tuple[UUID, dt.datetime]],
    tolerance: dt.timedelta = dt.timedelta(0),
) -> bool:
    """True when `order` is open on a table another bill took in, and was opened after that. Two
    tablets' clocks are compared, so an order opened up to `tolerance` before the join counts too
    (a manager looks; never a missed one)."""
    if order.table_id is None or order.status is not OrderStatus.open:
        return False
    held = joined.get(order.table_id)
    if held is None:
        return False
    holder, since = held
    return (
        order.id != holder
        and order.merged_into_order_id is None
        and order.opened_at > since - tolerance
    )
