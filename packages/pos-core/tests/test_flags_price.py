"""#310 (ERMO, 2026-12-10, "Flag any change"): a line charged at another price than the menu's
on the order's business date raises `price_changed`, which holds the sale until a manager clears
it. An item marked "precio abierto" never does. Each line is checked once, when the server first
receives it, and the flag stays (`STICKY`): a later menu change never clears a hold nobody
reviewed. Proposed, settled by his agent: options count (another price, another group, a group
the item does not offer, a money-off option taken twice); a fractional quantity counts; a
discount recorded as a discount does not (`pos.discount` covers it)."""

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
from tamal_pos_core.prices import OPEN_PRICE_FLOOR

TACOS, FISH, UNPRICED = ITEMS[0], ITEMS[1], ITEMS[2]
EXTRAS, SIDES = UUID(int=600), UUID(int=601)
EXTRA_CHEESE, NO_ONION, NO_TORTILLA, FRIES = (UUID(int=n) for n in (500, 501, 502, 503))
NO_CHEESE, NO_SALSA = UUID(int=504), UUID(int=505)
TODAY = T0.date()
YESTERDAY = TODAY - dt.timedelta(days=1)
MENU = {(TACOS, TODAY): 12000, (TACOS, YESTERDAY): 11000, (FISH, TODAY): 30000}

PRICES = MenuPrices(
    price_on=lambda item, day: MENU.get((item, day)),
    open_price=frozenset({FISH}),
    option_deltas={
        EXTRA_CHEESE: 1500,
        NO_ONION: 0,
        NO_TORTILLA: -500,
        FRIES: 3000,
        NO_CHEESE: -300,
        NO_SALSA: -100,
    },
    option_groups={
        EXTRA_CHEESE: EXTRAS,
        NO_ONION: EXTRAS,
        NO_TORTILLA: EXTRAS,
        FRIES: SIDES,
        NO_CHEESE: EXTRAS,
        NO_SALSA: EXTRAS,
    },
    group_max={EXTRAS: 2, SIDES: 1},
    item_groups={TACOS: frozenset({EXTRAS})},
)
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS, menu_prices=PRICES)
OFFERS_FISH = replace(PRICES, item_groups={TACOS: frozenset({EXTRAS}), FISH: frozenset({EXTRAS})})


def flags(document: p.Order) -> list[SyncFlag]:
    merged = merge_order(None, document, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def mod(option: UUID, delta: int, *, group: UUID = EXTRAS, qty: int = 1) -> p.LineModifier:
    return p.LineModifier(
        group_id=group, option_id=option, name="Opción", price_delta=delta, qty=qty
    )


def with_mods(*mods: p.LineModifier) -> p.OrderLine:
    return line(1, 12000).model_copy(update={"modifiers": list(mods)})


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


def test_an_open_price_item_goes_through_at_any_price_and_quantity() -> None:
    """The fish of the day, priced by the kitchen at 380 pesos today, is not flagged."""
    assert flags(order([line(1, 38000, item=1)])) == []
    assert flags(order([line(1, 38000, "0.75", item=1)])) == []  # by weight


def test_an_open_price_line_under_the_floor_is_flagged() -> None:
    """#746 (proposed): the fish at 1 centavo is held; at the floor (1 peso) it goes through."""
    assert flags(order([line(1, 1, item=1)])) == [SyncFlag.price_changed]
    assert flags(order([line(1, 0, item=1)])) == [SyncFlag.price_changed]
    assert flags(order([line(1, OPEN_PRICE_FLOOR - 1, item=1)])) == [SyncFlag.price_changed]
    assert flags(order([line(1, OPEN_PRICE_FLOOR, item=1)])) == []


def test_an_open_price_line_that_charges_under_the_floor_is_flagged() -> None:
    """#746 round 1: a tiny quantity or a money-off option must not get round the floor."""
    assert flags(order([line(1, 38000, "0.000001", item=1)])) == [SyncFlag.price_changed]
    assert flags(order([line(1, 38000, "0.0026", item=1)])) == [SyncFlag.price_changed]
    assert flags(order([line(1, 38000, "0.75", item=1)])) == []
    cheap = line(1, 100, item=1).model_copy(update={"modifiers": [mod(NO_TORTILLA, -500)]})
    free = merge_order(None, order([cheap]), replace(KNOWS, menu_prices=OFFERS_FISH))
    assert free.result.flags == [SyncFlag.price_changed]


def test_an_open_price_line_under_the_dishs_own_floor_is_flagged() -> None:
    """#750 (proposed): an owner who set the fish's floor at 150 pesos holds a line under it, even
    one over the 1 peso floor; at the floor it goes through. A dish with no floor of its own keeps
    the 1 peso one, and a floor under 1 peso never lowers that one."""
    floor = replace(PRICES, min_price={FISH: 15000})
    own = replace(KNOWS, menu_prices=floor)

    def held(document: p.Order, ctx: object = own) -> list[SyncFlag]:
        return merge_order(None, document, ctx).result.flags  # type: ignore[arg-type]

    assert held(order([line(1, 14999, item=1)])) == [SyncFlag.price_changed]
    assert held(order([line(1, 100, item=1)])) == [SyncFlag.price_changed]
    assert held(order([line(1, 15000, item=1)])) == []
    by_kilo = replace(KNOWS, menu_prices=replace(floor, by_weight=frozenset({FISH})))
    assert held(order([line(1, 38000, "0.75", item=1)]), by_kilo) == []  # price is per kilo
    assert held(order([line(1, 14999, "0.75", item=1)]), by_kilo) == [SyncFlag.price_changed]
    assert held(order([line(1, 14999, item=1)]), KNOWS) == []  # no floor set: the 1 peso one
    low = replace(KNOWS, menu_prices=replace(PRICES, min_price={FISH: 1}))
    assert held(order([line(1, 50, item=1)]), low) == [SyncFlag.price_changed]
    assert held(order([line(1, 100, item=1)]), low) == []


def test_a_dishs_floor_is_not_got_round_by_a_fraction_or_a_money_off_option() -> None:
    """#750 round 1: at the floor with 0.01 of the plate (charges $1.50) or with a money-off option
    that takes the net price under it, the line is held. By weight the floor is per kilo."""
    floor = replace(OFFERS_FISH, min_price={FISH: 15000})
    own = replace(KNOWS, menu_prices=floor)
    assert merge_order(None, order([line(1, 15000, "0.01", item=1)]), own).result.flags == [
        SyncFlag.price_changed
    ]
    cheap = line(1, 15000, item=1).model_copy(update={"modifiers": [mod(NO_TORTILLA, -500)]})
    assert merge_order(None, order([cheap]), own).result.flags == [SyncFlag.price_changed]
    # 150 plus a 15 peso extra is over the floor; a whole count of 2 is fine
    extra = line(1, 15000, item=1).model_copy(update={"modifiers": [mod(EXTRA_CHEESE, 1500)]})
    assert merge_order(None, order([extra]), own).result.flags == []
    assert merge_order(None, order([line(1, 15000, "2", item=1)]), own).result.flags == []
    # round 2: paid add-ons cannot carry a dish rung under its floor
    carried = line(1, 100, item=1).model_copy(
        update={"modifiers": [mod(EXTRA_CHEESE, 1500, qty=10)]}
    )
    assert merge_order(None, order([carried]), replace(own, menu_prices=floor)).result.flags == [
        SyncFlag.price_changed
    ]


def test_a_dishs_floor_holds_nothing_for_another_dish() -> None:
    """A floor is of its own dish: the tacos (menu price 120) are unaffected by the fish's."""
    own = replace(KNOWS, menu_prices=replace(PRICES, min_price={FISH: 15000}))
    assert merge_order(None, order([line(1, 12000)]), own).result.flags == []


def test_an_item_with_no_menu_price_that_day_is_flagged() -> None:
    """Nothing to compare with: fail safe, a manager looks at it."""
    assert flags(order([line(1, 5000, item=2)])) == [SyncFlag.price_changed]


def test_an_item_the_menu_does_not_have_is_left_to_unknown_menu_item() -> None:
    stranger = line(1, 5000).model_copy(update={"menu_item_id": UUID(int=999)})
    assert flags(order([stranger])) == [SyncFlag.unknown_menu_item]


def test_a_fraction_of_a_plate_is_a_price_change() -> None:
    """The 120-peso plate at its price but a sixth of it charges 20 pesos."""
    assert flags(order([line(1, 12000, "0.166667")])) == [SyncFlag.price_changed]
    assert flags(order([line(1, 12000, "2")])) == []


def test_options_at_their_catalog_price_and_group_raise_nothing() -> None:
    lunch = with_mods(mod(EXTRA_CHEESE, 1500, qty=2), mod(NO_ONION, 0), mod(NO_TORTILLA, -500))
    assert flags(order([lunch])) == []


def test_an_option_off_the_catalog_is_flagged() -> None:
    """A tablet could ring the plate at its price with an option worth -100 pesos."""
    for odd in (
        mod(EXTRA_CHEESE, -10000),  # another price
        mod(UUID(int=599), 0),  # an option the catalog does not have
        mod(FRIES, 3000, group=EXTRAS),  # another group than its own
        mod(FRIES, 3000, group=SIDES),  # a group the plate does not offer
        mod(NO_TORTILLA, -500, qty=3),  # money off, taken three times
    ):
        assert flags(order([with_mods(odd)])) == [SyncFlag.price_changed], odd


def test_money_off_options_are_counted_however_they_are_listed() -> None:
    """24 copies of "sin tortilla" (-5 pesos) would ring the plate at 0; a group that allows 2
    choices allows 2 money-off options, not 3."""
    twice = with_mods(mod(NO_TORTILLA, -500), mod(NO_TORTILLA, -500))
    assert flags(order([twice])) == [SyncFlag.price_changed]
    two = with_mods(mod(NO_TORTILLA, -500), mod(NO_CHEESE, -300))
    assert flags(order([two])) == []
    three = with_mods(mod(NO_TORTILLA, -500), mod(NO_CHEESE, -300), mod(NO_SALSA, -100))
    assert flags(order([three])) == [SyncFlag.price_changed]


def test_a_discount_recorded_as_a_discount_is_not_a_price_change() -> None:
    """The line keeps the menu price; whether the discount was allowed is `pos.discount`'s."""
    discounted = line(1, 12000).model_copy(update={"discount": discount(by=MANAGER)})
    assert flags(order([discounted])) == []


def test_every_line_the_push_brings_is_checked_voided_or_replaced_too() -> None:
    voided = line(1, 2000).model_copy(update={"void": void(1)})
    assert SyncFlag.price_changed in flags(order([voided]))
    wrong = line(1, 2000)
    right = line(2, 12000, t=1).model_copy(update={"replaces_line_id": wrong.id})
    assert SyncFlag.price_changed in flags(order([wrong, right]))
    honest = line(3, 12000, t=2).model_copy(update={"replaces_line_id": right.id})
    assert flags(order([right, honest])) == []


def test_the_flag_stays_when_the_menu_changes_later() -> None:
    """A manager who rang her own plate at 20 cannot clear the hold by marking the item open
    price and pushing the order again: only a person's clearance settles it."""
    first = merge_order(None, order([line(1, 2000)]), KNOWS)
    assert first.result.flags == [SyncFlag.price_changed]
    assert first.document is not None
    opened = replace(KNOWS, menu_prices=replace(PRICES, open_price=frozenset({TACOS})))
    again = merge_order(first.document, edited(first.document, 5, note="mesa 4"), opened)
    assert again.result.flags == [SyncFlag.price_changed]


def test_a_stored_line_is_not_checked_again_after_a_price_change() -> None:
    """A table rung at 120 before the owner moves the price to 130 is not held when it pays."""
    first = merge_order(None, order([line(1, 12000)]), KNOWS)
    assert first.result.flags == [] and first.document is not None
    raised = {**MENU, (TACOS, TODAY): 13000}
    later = replace(
        KNOWS, menu_prices=replace(PRICES, price_on=lambda item, day: raised.get((item, day)))
    )
    again = merge_order(first.document, edited(first.document, 5, note="mesa 4"), later)
    assert again.result.flags == []
    # a line it brings now is checked against the new price
    more = edited(first.document, 6, lines=[*first.document.lines, line(2, 12000, t=6)])
    assert merge_order(first.document, more, later).result.flags == [SyncFlag.price_changed]


def test_without_menu_prices_the_check_is_off() -> None:
    no_prices = replace(KNOWS, menu_prices=None)
    assert merge_order(None, order([line(1, 2000)]), no_prices).result.flags == []
