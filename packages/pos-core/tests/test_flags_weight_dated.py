"""#501 item 1 (proposed, the recommended default): the minimum weight of an item sold by weight is
dated, as the default tax rate is (#473).

The owner raised arrachera's minimum to 0.1 kg today. A tablet that was offline sells a plate of
0.08 kg yesterday, when there was no minimum (only the 1 g floor), and sends it today: it goes
through, instead of being held against today's minimum. A plate of 0.08 kg rung today is held, and
so is one under 1 g on any day. Until the history is read (`min_weight_on` is None) the item's
current minimum (`min_weight`) is all there is.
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

ARRACHERA = ITEMS[3]
PER_KG = 48000
TODAY = T0.date()
YESTERDAY = TODAY - dt.timedelta(days=1)
DAY_OF = partial(business_date, timezone="America/Mexico_City", cutoff=dt.time(5))
MINIMUMS = {(ARRACHERA, YESTERDAY): None, (ARRACHERA, TODAY): D("0.1")}

PRICES = MenuPrices(
    price_on=lambda item, day: PER_KG,
    by_weight=frozenset({ARRACHERA}),
    min_weight_on=lambda item, day: MINIMUMS.get((item, day)),
)
KNOWS = replace(
    CTX,
    staff=STAFF,
    menu_item_ids=ITEMS,
    menu_prices=PRICES,
    business_date_of=DAY_OF,
    received_at=T0,
)


def held(qty: str, *, opened: dt.datetime, prices: MenuPrices = PRICES) -> bool:
    document: p.Order = order(
        [line(1, PER_KG, qty, item=3)], opened_at=opened, business_date=DAY_OF(opened)
    )
    merged = merge_order(None, document, replace(KNOWS, menu_prices=prices))
    return SyncFlag.price_changed in merged.result.flags


def test_a_plate_rung_before_the_minimum_was_set_goes_through_when_it_arrives_late() -> None:
    assert not held("0.08", opened=T0 - dt.timedelta(days=1))


def test_the_same_plate_rung_today_is_held() -> None:
    assert held("0.08", opened=T0)
    assert not held("0.1", opened=T0)


def test_under_a_gram_is_held_on_any_day() -> None:
    assert held("0.0009", opened=T0 - dt.timedelta(days=1))
    assert held("0.0009", opened=T0)


def test_without_the_history_the_items_current_minimum_holds_it() -> None:
    current = replace(PRICES, min_weight_on=None, min_weight={ARRACHERA: D("0.1")})
    assert held("0.08", opened=T0 - dt.timedelta(days=1), prices=current)


def test_an_order_dated_more_than_two_days_before_it_arrives_is_held_to_todays_minimum() -> None:
    # #512 (proposed, the recommended default): a tablet whose clock is wrong, or one that is
    # tampered with, could date an order before the owner set the minimum. Up to two calendar
    # days between the order's business date and the day received, the order's own day still
    # counts (a tablet offline overnight); further back, the day received's minimum holds it.
    assert not held("0.08", opened=T0 - dt.timedelta(days=2))
    assert held("0.08", opened=T0 - dt.timedelta(days=3))
    assert held("0.08", opened=T0 - dt.timedelta(days=30))
    assert not held("0.1", opened=T0 - dt.timedelta(days=3))
    # A minimum lowered since the order's day: the day received's lower one, nothing extra held.
    lowered = replace(
        PRICES, min_weight_on=lambda item, day: D("0.1") if day == TODAY else D("0.2")
    )
    assert not held("0.15", opened=T0 - dt.timedelta(days=3), prices=lowered)
    # An order dated in the future: its day's minimum is the current one, as the database gives.
    current = replace(PRICES, min_weight_on=lambda item, day: D("0.1") if day >= TODAY else None)
    assert held("0.08", opened=T0 + dt.timedelta(days=3), prices=current)


def test_a_new_line_on_an_order_opened_more_than_two_days_back_is_held_to_todays_minimum() -> None:
    # The window counts from the order's business date, not the line's: a line added to an order
    # opened four days ago is held to the day received's minimum.
    opened = T0 - dt.timedelta(days=4)
    plate = line(1, PER_KG, "0.2", item=3)
    stored = order([plate], opened_at=opened, business_date=DAY_OF(opened))
    pushed = order(
        [plate, line(2, PER_KG, "0.08", item=3)], opened_at=opened, business_date=DAY_OF(opened)
    )
    merged = merge_order(stored, pushed, KNOWS)
    assert SyncFlag.price_changed in merged.result.flags
