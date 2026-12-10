"""#463 item 2 (proposed, the recommended default): a tablet that backdates an order is checked
against today's menu too.

A new order's business date comes from `opened_at`, which the tablet sends. Before #463 a tablet
that opened an order "yesterday" (inside the sales window) sold at yesterday's menu price, lower
after a price rise, and nothing was held. Now a new line of an order whose business date is not the
server's business date when it receives the line is checked against the menu of both days: it must
be at the price of the order's own day and of the day it reaches the server, and since #473 at
the tax rate of the day received, or its order's day's when not lower (books no less IVA). A
price that did not change between the two days holds nothing, so an honest order rung before
midnight and sent after it goes through; one rung across a price change is held, and a person
clears it.
"""

import datetime as dt
from dataclasses import replace
from decimal import Decimal as D
from functools import partial

from pos_documents import CTX, ITEMS, STAFF, T0, line, order

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.context import MenuPrices, business_date

TACOS, WATER = ITEMS[0], ITEMS[2]
TODAY = T0.date()
YESTERDAY = TODAY - dt.timedelta(days=1)
"""Tacos went from $110 to $120 today; water is $30 both days."""
MENU = {(TACOS, YESTERDAY): 11000, (TACOS, TODAY): 12000, (WATER, YESTERDAY): 3000}
MENU[(WATER, TODAY)] = 3000
IVA, BORDER = D("0.16"), D("0.08")

PRICES = MenuPrices(
    price_on=lambda item, day: MENU.get((item, day)),
    tax_rate_on=lambda item, day: BORDER if day == YESTERDAY else IVA,
)
DAY_OF = partial(business_date, timezone="America/Mexico_City", cutoff=dt.time(5))
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS, menu_prices=PRICES, business_date_of=DAY_OF)
NOW = T0
"""The server receives the push today at 14:00 (Mexico City)."""


def backdated(*lines: p.OrderLine, opened: dt.datetime = T0 - dt.timedelta(days=1)) -> p.Order:
    """An order the tablet says it opened yesterday, as it would send it."""
    return order(list(lines), opened_at=opened, business_date=DAY_OF(opened))


def held(document: p.Order, stored: p.Order | None = None, at: dt.datetime = NOW) -> bool:
    merged = merge_order(stored, document, replace(KNOWS, received_at=at))
    return SyncFlag.price_changed in merged.result.flags


def at_rate(n: int, price: int, rate: D, item: int = 0) -> p.OrderLine:
    return line(n, price, item=item).model_copy(update={"tax_rate": rate})


def test_a_backdated_order_at_yesterdays_lower_price_is_held() -> None:
    """The hole: a tablet opens an order "yesterday" to sell tacos at $110 after the rise."""
    assert held(backdated(at_rate(1, 11000, BORDER)))


def test_the_same_order_received_yesterday_is_not_held() -> None:
    """Rung and sent yesterday, at yesterday's price: nothing to review."""
    on_time = T0 - dt.timedelta(days=1) + dt.timedelta(minutes=1)
    assert not held(backdated(at_rate(1, 11000, BORDER)), at=on_time)


def test_a_backdated_order_at_a_price_that_did_not_change_is_not_held() -> None:
    """Water was $30 and 16 % both days: nothing was gained by the date."""
    same_rate = replace(PRICES, tax_rate_on=lambda item, day: IVA)
    knows = replace(KNOWS, received_at=NOW, menu_prices=same_rate)
    merged = merge_order(None, backdated(at_rate(1, 3000, IVA, item=2)), knows)
    assert SyncFlag.price_changed not in merged.result.flags


def test_an_order_rung_before_the_cutoff_and_sent_after_it_is_held_only_on_a_change() -> None:
    """Opened at 04:50 (yesterday's business day), sent at 05:10 (today's)."""
    same_rate = replace(PRICES, tax_rate_on=lambda item, day: IVA)
    knows = replace(KNOWS, menu_prices=same_rate)
    opened = dt.datetime(2026, 12, 1, 4, 50, tzinfo=T0.tzinfo)
    sent = opened + dt.timedelta(minutes=20)
    water = backdated(at_rate(1, 3000, IVA, item=2), opened=opened)
    tacos = backdated(at_rate(1, 11000, IVA), opened=opened)
    merged_water = merge_order(None, water, replace(knows, received_at=sent))
    merged_tacos = merge_order(None, tacos, replace(knows, received_at=sent))
    assert SyncFlag.price_changed not in merged_water.result.flags
    assert SyncFlag.price_changed in merged_tacos.result.flags


def test_a_late_line_at_its_orders_higher_tax_rate_is_not_held() -> None:
    """#473 (proposed): water at $30 both days; the restaurant moved from 16 % to the border
    zone's 8 % today. A tablet that was offline sends yesterday's order today at yesterday's 16 %:
    sold right, and it books no less IVA than today's rate, so nothing to review."""
    fell = replace(PRICES, tax_rate_on=lambda item, day: IVA if day == YESTERDAY else BORDER)
    knows = replace(KNOWS, received_at=NOW, menu_prices=fell)
    merged = merge_order(None, backdated(at_rate(1, 3000, IVA, item=2)), knows)
    assert SyncFlag.price_changed not in merged.result.flags


def test_a_late_line_at_its_orders_lower_tax_rate_is_held() -> None:
    """#473 (proposed): the 8 % border rate ended yesterday and today is 16 %. Yesterday's order
    sent today at 8 % may be an honest offline tablet, or one that backdates the order to book
    less IVA: as with a price (#463), it is held and a person clears it."""
    assert held(backdated(at_rate(1, 3000, BORDER, item=2)))


def test_a_late_line_at_the_rate_of_the_day_received_is_not_held() -> None:
    """#473 (proposed): a table open across the cutoff gets a water at today's 16 %, the rate the
    tablet pulled; its order's day had 8 %."""
    assert not held(backdated(at_rate(1, 3000, IVA, item=2)))


def test_a_late_line_at_a_rate_of_neither_day_is_held() -> None:
    assert held(backdated(at_rate(1, 3000, D("0"), item=2)))


def test_an_order_of_today_at_yesterdays_rate_is_held() -> None:
    """Rung today at the 8 % that ended yesterday: only today's rate is right."""
    today = order([at_rate(1, 3000, BORDER, item=2)], opened_at=T0, business_date=TODAY)
    assert held(today)


def test_a_new_line_on_yesterdays_stored_order_is_checked_against_today_too() -> None:
    """The order was stored yesterday; a tablet adds a $110 taco to it today."""
    on_time = T0 - dt.timedelta(days=1) + dt.timedelta(minutes=1)
    first = merge_order(
        None, backdated(at_rate(1, 11000, BORDER)), replace(KNOWS, received_at=on_time)
    )
    assert first.document is not None
    assert SyncFlag.price_changed not in first.result.flags
    more = first.document.model_copy(
        update={"lines": [*first.document.lines, at_rate(2, 11000, BORDER)]}
    )
    assert held(more, stored=first.document)


def test_without_the_servers_clock_only_the_orders_day_is_checked() -> None:
    """A caller that passes no `received_at` (the engine's own tests) keeps the old rule."""
    merged = merge_order(None, backdated(at_rate(1, 11000, BORDER)), KNOWS)
    assert SyncFlag.price_changed not in merged.result.flags
