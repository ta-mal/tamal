"""#310: what a push compares each new line with (`tamal_pos_core.MenuPrices`).

ERMO's decision of 2026-12-10 ("Flag any change", docs/decisions/pos-sync.md): a line charged at
another price than the menu's holds the sale for review (`price_changed`), unless its item is
marked "open price"; an item marked "sold by weight" (#462) may have any quantity; a new line at
another tax rate than the snapshot's, or with an archived option, is held too (#462). The menu price
is the one in effect at the device's location on the order's business date, read as the snapshot
reads it (`app.pos_push_menu_prices`, with the modifier groups the item offers); an option's is its
catalog `price_delta` and group (`app.pos_push_option_prices`). Runs as the backend, in the push's
transaction.
"""

import datetime as dt
from collections.abc import Callable, Iterable, Mapping
from decimal import Decimal
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.pos import Order, SyncFlag
from tamal_pos_core import MenuPrices

Conn = psycopg.Connection[Any]


def days_of(
    pushed: Iterable[Order],
    stored: Mapping[UUID, Order],
    business_date_of: Callable[[dt.datetime], dt.date],
    *,
    today: dt.date | None = None,
) -> set[dt.date]:
    """The business date the merge gives each pushed order: a stored order keeps its own; a new
    one gets the server's, worked out from its opening (never the date the tablet sends). Plus
    `today`, the server's business date at the push (#463): a line of an order of another day is
    checked against that day's menu too (`tamal_pos_core.prices.days_checked`)."""
    days = {
        stored[order.id].business_date if order.id in stored else business_date_of(order.opened_at)
        for order in pushed
    }
    return days if today is None else days | {today}


def load(
    conn: Conn,
    device_id: UUID,
    pushed: Iterable[Order],
    stored: Mapping[UUID, Order],
    business_date_of: Callable[[dt.datetime], dt.date],
    *,
    today: dt.date | None = None,
) -> MenuPrices:
    """The menu prices of the items and options the pushed orders name, on their business dates
    and on `today` (see `days_of`). Only lines the server has not received are checked, and those
    come with the push; since #517 (proposed) also the lines the server holds of an order stored
    with `unknown_menu_item` (`prices.rung_off_menu`), which a tablet may leave out of its push
    (`test_price_stored_lines_db.py`). The stored lines of any other order are not loaded."""
    pushed = list(pushed)
    lines = [line for order in pushed for line in order.lines] + [
        line
        for order in pushed
        if order.id in stored and SyncFlag.unknown_menu_item in stored[order.id].flags
        for line in stored[order.id].lines
    ]
    items = sorted({line.menu_item_id for line in lines})
    options = sorted({m.option_id for line in lines for m in line.modifiers})
    prices: dict[tuple[UUID, dt.date], int | None] = {}
    rates: dict[tuple[UUID, dt.date], Decimal] = {}
    open_price: set[UUID] = set()
    by_weight: set[UUID] = set()
    min_price: dict[UUID, int] = {}
    min_weight: dict[tuple[UUID, dt.date], Decimal | None] = {}
    item_groups: dict[UUID, frozenset[UUID]] = {}
    if items:
        rows = conn.execute(
            "select item_id, on_day, is_open, price_gross, group_ids, is_by_weight, tax_rate,"
            " min_weight_kg, min_price"
            " from app.pos_push_menu_prices(%s, %s, %s)",
            (device_id, items, sorted(days_of(pushed, stored, business_date_of, today=today))),
        ).fetchall()
        for item_id, day, is_open, price, groups, is_by_weight, rate, min_kg, floor in rows:
            prices[(item_id, day)] = price
            if floor is not None:
                min_price[item_id] = floor  # #750 (proposed): the current floor, not dated
            rates[(item_id, day)] = rate
            item_groups[item_id] = frozenset(groups)
            if is_open:
                open_price.add(item_id)
            if is_by_weight:
                by_weight.add(item_id)
                min_weight[(item_id, day)] = min_kg  # #477, dated by #501 (proposed)
    deltas: dict[UUID, int] = {}
    option_groups: dict[UUID, UUID] = {}
    group_max: dict[UUID, int] = {}
    archived: set[UUID] = set()
    if options:
        rows = conn.execute(
            "select option_id, price_delta, group_id, max_select, is_active"
            " from app.pos_push_option_prices(%s, %s)",
            (device_id, options),
        ).fetchall()
        for option_id, delta, group_id, max_select, is_active in rows:
            deltas[option_id] = delta
            option_groups[option_id] = group_id
            group_max[group_id] = max_select
            if not is_active:
                archived.add(option_id)
    # TODO: #1937 pass the catalog's off-menu items (`off_menu`) and the location's limit
    # (`off_menu_pin_above`) once the database stores them; until then none is marked here.
    # TODO: #2284 fill `kinds` from the menu so a line's kind is checked (TM-2277), like the mock.
    return MenuPrices(
        price_on=lambda item, day: prices.get((item, day)),
        open_price=frozenset(open_price),
        by_weight=frozenset(by_weight),
        min_price=min_price,
        min_weight_on=lambda item, day: min_weight.get((item, day)),
        option_deltas=deltas,
        option_groups=option_groups,
        group_max=group_max,
        item_groups=item_groups,
        archived_options=frozenset(archived),
        tax_rate_on=lambda item, day: rates.get((item, day)),
    )
