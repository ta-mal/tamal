"""#310 (ERMO, 2026-12-10, "Flag any change"): a live line charged at another price than the
menu's on the order's business date raises `price_changed`, which holds the sale until a manager
clears it. An item marked "precio abierto" never does. Proposed, settled by his agent: a modifier
at another price than the catalog's counts too (a negative option would otherwise undo the
check); a discount recorded as a discount does not (`pos.discount` covers it); a voided or
replaced line is no sale, so its price is not checked."""

import datetime as dt
from dataclasses import replace
from uuid import UUID

from pos_documents import CTX, ITEMS, MANAGER, STAFF, T0, discount, line, order, void
from pos_documents import edit as edited

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.context import MenuPrices

TACOS, FISH, UNPRICED = ITEMS[0], ITEMS[1], ITEMS[2]
EXTRA_CHEESE, NO_ONION = UUID(int=500), UUID(int=501)
TODAY = T0.date()
YESTERDAY = TODAY - dt.timedelta(days=1)
MENU = {(TACOS, TODAY): 12000, (TACOS, YESTERDAY): 11000, (FISH, TODAY): 30000}

PRICES = MenuPrices(
    price_on=lambda item, day: MENU.get((item, day)),
    open_price=frozenset({FISH}),
    option_deltas={EXTRA_CHEESE: 1500, NO_ONION: 0},
)
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS, menu_prices=PRICES)


def flags(document: p.Order) -> list[SyncFlag]:
    merged = merge_order(None, document, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def mod(option: UUID, delta: int) -> p.LineModifier:
    return p.LineModifier(
        group_id=UUID(int=600), option_id=option, name="Opción", price_delta=delta
    )


def test_a_line_at_the_menu_price_raises_nothing() -> None:
    assert flags(order([line(1, 12000)])) == []


def test_a_waiter_who_rings_a_120_peso_plate_at_20_raises_price_changed() -> None:
    assert flags(order([line(1, 2000)])) == [SyncFlag.price_changed]


def test_a_higher_price_is_flagged_too() -> None:
    """Any change, not only a lower one: overcharging a customer is caught as well."""
    assert flags(order([line(1, 12001)])) == [SyncFlag.price_changed]


def test_the_price_is_the_one_in_effect_on_the_orders_business_date() -> None:
    assert flags(order([line(1, 11000)], business_date=YESTERDAY)) == []
    assert flags(order([line(1, 12000)], business_date=YESTERDAY)) == [SyncFlag.price_changed]


def test_an_open_price_item_goes_through_at_any_price() -> None:
    """The fish of the day, priced by the kitchen at 380 pesos today, is not flagged."""
    assert flags(order([line(1, 38000, item=1)])) == []


def test_an_item_with_no_menu_price_that_day_is_flagged() -> None:
    """Nothing to compare with: fail safe, a manager looks at it."""
    assert flags(order([line(1, 5000, item=2)])) == [SyncFlag.price_changed]


def test_an_item_the_menu_does_not_have_is_left_to_unknown_menu_item() -> None:
    stranger = line(1, 5000).model_copy(update={"menu_item_id": UUID(int=999)})
    assert flags(order([stranger])) == [SyncFlag.unknown_menu_item]


def test_a_modifier_at_its_catalog_price_raises_nothing() -> None:
    with_cheese = line(1, 12000).model_copy(
        update={"modifiers": [mod(EXTRA_CHEESE, 1500), mod(NO_ONION, 0)]}
    )
    assert flags(order([with_cheese])) == []


def test_a_modifier_at_another_price_or_unknown_is_flagged() -> None:
    """A tablet could ring the plate at its price with an option worth -100 pesos."""
    cheap = line(1, 12000).model_copy(update={"modifiers": [mod(EXTRA_CHEESE, -10000)]})
    assert flags(order([cheap])) == [SyncFlag.price_changed]
    unknown = line(1, 12000).model_copy(update={"modifiers": [mod(UUID(int=599), 0)]})
    assert flags(order([unknown])) == [SyncFlag.price_changed]


def test_a_discount_recorded_as_a_discount_is_not_a_price_change() -> None:
    """The line keeps the menu price; whether the discount was allowed is `pos.discount`'s."""
    discounted = line(1, 12000).model_copy(update={"discount": discount(by=MANAGER)})
    assert flags(order([discounted])) == []


def test_a_voided_or_replaced_line_is_not_checked() -> None:
    voided = line(1, 2000).model_copy(update={"void": void(1)})
    assert SyncFlag.price_changed not in flags(order([voided]))
    wrong = line(1, 2000)
    right = line(2, 12000, t=1).model_copy(update={"replaces_line_id": wrong.id})
    assert flags(order([wrong, right])) == []


def test_the_flag_goes_once_the_menu_says_the_price_is_open() -> None:
    """A state flag: worked out again on every push, so marking the item later settles it."""
    first = merge_order(None, order([line(1, 2000)]), KNOWS)
    assert first.result.flags == [SyncFlag.price_changed]
    assert first.document is not None
    opened = replace(KNOWS, menu_prices=replace(PRICES, open_price=frozenset({TACOS})))
    again = merge_order(first.document, edited(first.document, 5, note="mesa 4"), opened)
    assert again.result.flags == []


def test_without_menu_prices_the_check_is_off() -> None:
    no_prices = replace(KNOWS, menu_prices=None)
    assert merge_order(None, order([line(1, 2000)]), no_prices).result.flags == []
