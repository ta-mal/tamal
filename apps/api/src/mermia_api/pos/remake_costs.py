"""#1597 (proposed): what a push's new remakes cost (`tamal_pos_core.PushContext.remake_cost_on`).

A `line_remade` event the server has not stored gets the recipe cost of the dish it remakes on
the order's business date (`tamal_pos_core.remakes.with_waste_costs`). Only the dishes of the
orders that bring such an event are read, on those orders' business dates, through
`app.pos_push_dish_costs` (the device's own location; the costing routes' `app.dish_costs`).
Runs as the backend, in the push's transaction.
"""

import datetime as dt
from collections.abc import Callable, Iterable, Mapping
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.pos import Order, OrderEventKind

Conn = psycopg.Connection[Any]
CostOn = Callable[[UUID, dt.date], int | None]


def wanted(
    pushed: Iterable[Order],
    stored: Mapping[UUID, Order],
    business_date_of: Callable[[dt.datetime], dt.date],
) -> tuple[set[UUID], set[dt.date]]:
    """The dishes and days to read: every dish of an order whose push brings a remake the server
    does not hold (the lines it holds too: a remake may name a line sent in an earlier push), on
    the date the merge gives that order (a stored order keeps its own)."""
    items: set[UUID] = set()
    days: set[dt.date] = set()
    for order in pushed:
        held = stored.get(order.id)
        known = {e.id for e in held.events} if held is not None else set()
        if not any(
            e.kind is OrderEventKind.line_remade and e.id not in known for e in order.events
        ):
            continue
        items |= {line.menu_item_id for line in order.lines}
        if held is not None:
            items |= {line.menu_item_id for line in held.lines}
        days.add(held.business_date if held is not None else business_date_of(order.opened_at))
    return items, days


def load(
    conn: Conn,
    device_id: UUID,
    pushed: Iterable[Order],
    stored: Mapping[UUID, Order],
    business_date_of: Callable[[dt.datetime], dt.date],
) -> CostOn:
    items, days = wanted(pushed, stored, business_date_of)
    costs: dict[tuple[UUID, dt.date], int] = {}
    if items and days:
        rows = conn.execute(
            "select item_id, on_day, cost from app.pos_push_dish_costs(%s, %s, %s)",
            (device_id, sorted(items), sorted(days)),
        ).fetchall()
        costs = {(item, day): cost for item, day, cost in rows}
    return lambda item, day: costs.get((item, day))
