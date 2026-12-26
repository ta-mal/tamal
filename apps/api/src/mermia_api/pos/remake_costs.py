"""#1597 (proposed): what a push's new remakes cost (`tamal_pos_core.PushContext.remake_cost_on`).

A `line_remade` event the server has not stored gets the recipe cost of the dish it remakes on
the order's business date (`tamal_pos_core.remakes.with_waste_costs`). Only the dishes of the
orders that bring such an event are read, on those orders' business dates, through
`app.pos_push_dish_costs` (the device's own location; the costing routes' `app.dish_costs`).
Runs as the backend, in the push's transaction.
"""

import datetime as dt
import logging
from collections.abc import Callable, Iterable, Mapping
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.pos import Order, OrderEventKind

_log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]
CostOn = Callable[[UUID, dt.date], int | None]


MAX_PAIRS = 200
"""The most (dish, day) pairs one push reads (the SQL takes no more either). A push past it is
abnormal (a remake is one dish); the remakes past it are stored with no cost, never refused."""


def wanted(
    pushed: Iterable[Order],
    stored: Mapping[UUID, Order],
    business_date_of: Callable[[dt.datetime], dt.date],
    device_id: UUID | None = None,
) -> list[tuple[UUID, dt.date]]:
    """The (dish, day) pairs to read: the dish of each line a remake the server does not hold
    names (a line of this push or one it holds: the remake may name a line sent earlier), on the
    date the merge gives that order (a stored order keeps its own). Sorted, at most `MAX_PAIRS`;
    past it, a warning names the pushing device and the orders whose remakes got no cost."""
    pairs: set[tuple[UUID, dt.date]] = set()
    orders: list[UUID] = []
    for order in pushed:
        held = stored.get(order.id)
        known = {e.id for e in held.events} if held is not None else set()
        named = {
            str(e.data.get("line_id", "")).lower()
            for e in order.events
            if e.kind is OrderEventKind.line_remade and e.id not in known
        }
        if not named:
            continue
        orders.append(order.id)
        day = held.business_date if held is not None else business_date_of(order.opened_at)
        lines = [*order.lines, *(held.lines if held is not None else [])]
        pairs |= {
            (line.menu_item_id, day)
            for line in lines
            if str(line.id) in named and line.sent_at is not None
        }
    if len(pairs) > MAX_PAIRS:
        _log.warning(
            "remake costs: %d (dish, day) pairs past the %d a push reads; no cost for them"
            " (device %s, orders %s)",
            len(pairs) - MAX_PAIRS,
            MAX_PAIRS,
            device_id,
            ", ".join(str(o) for o in orders[:20]),
        )
    return sorted(pairs)[:MAX_PAIRS]


def load(
    conn: Conn,
    device_id: UUID,
    pushed: Iterable[Order],
    stored: Mapping[UUID, Order],
    business_date_of: Callable[[dt.datetime], dt.date],
) -> CostOn:
    pairs = wanted(pushed, stored, business_date_of, device_id)
    costs: dict[tuple[UUID, dt.date], int] = {}
    if pairs:
        rows = conn.execute(
            "select item_id, on_day, cost from app.pos_push_dish_costs(%s, %s, %s)",
            (device_id, [item for item, _ in pairs], [day for _, day in pairs]),
        ).fetchall()
        costs = {(item, day): cost for item, day, cost in rows}
    return lambda item, day: costs.get((item, day))
