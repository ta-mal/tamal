"""TM-1830 (proposed, recommended default, waiter loop r52): a joined table stays taken.

When a bill is joined into another table's, the joined bill's table is still occupied while the
bill that took it in is open (the tablets show it "Unida a Mesa 5"). A tablet that had not heard
of the join may open an order on that table afterwards. The server stores it, never refuses it, and
flags it `sync_conflict` so a manager merges it into the bill or moves it. Worked out from the
server's facts on every push, so the flag goes when the order is joined, moved, closed or
cancelled, or when the bill that holds the table closes (the table is then no longer in
`PushContext.joined_tables`).
"""

import datetime as dt
from collections.abc import Iterable, Mapping
from uuid import UUID

from tamal_contracts.pos import Order, OrderStatus


def joined_tables_of(orders: Iterable[Order]) -> dict[UUID, tuple[UUID, dt.datetime]]:
    """The tables a bill took in while it is open, from the orders the server holds: a bill joined
    away (`merged_into_order_id`) whose table is not the table of the open bill it went into. The
    instant is the joined bill's `cancelled_at`; two bills taking one table keep the earlier. The
    real API reads the same rows in `app.pos_push_context` (rows of kind `joined_table`)."""
    held = list(orders)
    open_tables = {o.id: o.table_id for o in held if o.status is OrderStatus.open}
    found: dict[UUID, tuple[UUID, dt.datetime]] = {}
    for gone in held:
        into = gone.merged_into_order_id
        if gone.table_id is None or into is None or gone.cancelled_at is None:
            continue
        if into not in open_tables or open_tables[into] == gone.table_id:
            continue
        kept = found.get(gone.table_id)
        if kept is None or gone.cancelled_at < kept[1]:
            found[gone.table_id] = (into, gone.cancelled_at)
    return found


def on_joined_table(order: Order, joined: Mapping[UUID, tuple[UUID, dt.datetime]]) -> bool:
    """True when `order` is open on a table another bill took in, and was opened after that."""
    if order.table_id is None or order.status is not OrderStatus.open:
        return False
    held = joined.get(order.table_id)
    if held is None:
        return False
    holder, since = held
    return order.id != holder and order.merged_into_order_id is None and order.opened_at > since
