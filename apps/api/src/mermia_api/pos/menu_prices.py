"""#310: what a push compares each line's price with (`tamal_pos_core.MenuPrices`).

ERMO's decision of 2026-12-10 ("Flag any change", docs/decisions/pos-sync.md): a line charged at
another price than the menu's holds the sale for review (`price_changed`), unless its item is
marked "open price". The menu price is the one in effect at the device's location on the order's
business date, read as the snapshot reads it (`app.pos_push_menu_prices`); an option's is its
catalog `price_delta` (`app.pos_push_option_prices`). Runs as the backend, in the push's
transaction.
"""

import datetime as dt
from collections.abc import Callable, Iterable
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.pos import Order
from tamal_pos_core import MenuPrices

Conn = psycopg.Connection[Any]


def days_of(
    orders: Iterable[Order], business_date_of: Callable[[dt.datetime], dt.date]
) -> set[dt.date]:
    """Every business date the merge can give these orders: the one each carries (a stored order
    keeps its own) and the one the server works out from its opening (a new one gets that)."""
    days: set[dt.date] = set()
    for order in orders:
        days.add(order.business_date)
        days.add(business_date_of(order.opened_at))
    return days


def load(
    conn: Conn,
    device_id: UUID,
    orders: Iterable[Order],
    business_date_of: Callable[[dt.datetime], dt.date],
) -> MenuPrices:
    """The menu prices of the items and options `orders` name, on the days they may be of.
    `orders`: the pushed orders and their stored copies (the merge keeps the lines of both)."""
    orders = list(orders)
    items = sorted({line.menu_item_id for order in orders for line in order.lines})
    options = sorted(
        {m.option_id for order in orders for line in order.lines for m in line.modifiers}
    )
    prices: dict[tuple[UUID, dt.date], int | None] = {}
    open_price: set[UUID] = set()
    if items:
        rows = conn.execute(
            "select item_id, on_day, is_open, price_gross"
            " from app.pos_push_menu_prices(%s, %s, %s)",
            (device_id, items, sorted(days_of(orders, business_date_of))),
        ).fetchall()
        for item_id, day, is_open, price in rows:
            prices[(item_id, day)] = price
            if is_open:
                open_price.add(item_id)
    deltas: dict[UUID, int] = {}
    if options:
        rows = conn.execute(
            "select option_id, price_delta from app.pos_push_option_prices(%s, %s)",
            (device_id, options),
        ).fetchall()
        deltas = {option_id: delta for option_id, delta in rows}
    return MenuPrices(
        price_on=lambda item, day: prices.get((item, day)),
        open_price=frozenset(open_price),
        option_deltas=deltas,
    )
