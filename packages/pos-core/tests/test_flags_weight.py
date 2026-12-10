"""#462 (proposed, the recommended default; ERMO had not answered): an item marked "sold by
weight" (`MenuItem.sold_by_weight`, "Arrachera por kilo, $480/kg") is priced per kilo. A line of it
may have any quantity (0.35 kg is $168), and its `price`, per kilo, is still checked against the
menu's. A fraction of any other item still raises `price_changed`; open price still checks
nothing."""

from dataclasses import replace
from decimal import Decimal

from pos_documents import CTX, ITEMS, STAFF, line, order
from test_flags_price import PRICES, flags

from tamal_contracts import money
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order

TACOS, FISH, ARRACHERA = ITEMS[0], ITEMS[1], ITEMS[3]
PER_KG = 48000
BY_WEIGHT = replace(
    PRICES,
    price_on=lambda item, day: PER_KG if item == ARRACHERA else PRICES.price_on(item, day),
    by_weight=frozenset({ARRACHERA}),
)
WEIGHS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS, menu_prices=BY_WEIGHT)


def weighed(*lines: p.OrderLine) -> list[SyncFlag]:
    return merge_order(None, order(list(lines)), WEIGHS).result.flags


def test_350_grams_of_arrachera_at_480_a_kilo_raise_nothing() -> None:
    plate = line(1, PER_KG, "0.35", item=3)
    assert weighed(plate) == []
    assert money.line_gross(plate) == 16800  # $168


def test_any_quantity_of_it_goes_through_a_whole_kilo_too() -> None:
    assert weighed(line(1, PER_KG, "1.234", item=3)) == []
    assert weighed(line(1, PER_KG, "2", item=3)) == []


def test_a_weight_that_charges_nothing_is_held() -> None:
    """A millionth of a kilo at $480 rounds to 0 centavos: a free plate, not a weighing. So is
    1 g of something at $4 a kilo (0.4 centavos), though it weighs the minimum."""
    assert weighed(line(1, PER_KG, "0.000001", item=3)) == [SyncFlag.price_changed]
    cheap = replace(BY_WEIGHT, price_on=lambda item, day: 400 if item == ARRACHERA else PER_KG)
    ctx = replace(WEIGHS, menu_prices=cheap)
    held = merge_order(None, order([line(1, 400, "0.001", item=3)]), ctx)
    assert held.result.flags == [SyncFlag.price_changed]
    fine = merge_order(None, order([line(1, 400, "0.002", item=3)]), ctx)  # 0.8: 1 centavo
    assert fine.result.flags == []


def test_a_weight_under_one_gram_is_held_even_when_it_charges_something() -> None:
    """#470 (proposed): 0.0001 kg of arrachera charges 5 centavos, but it is a typo for 1 kg (or
    a plate given away). Under 1 g is held; 1 g itself ($0.48) goes through."""
    assert weighed(line(1, PER_KG, "0.0001", item=3)) == [SyncFlag.price_changed]
    assert weighed(line(1, PER_KG, "0.000999", item=3)) == [SyncFlag.price_changed]
    assert weighed(line(1, PER_KG, "0.001", item=3)) == []


MIN_PLATE = Decimal("0.1")
WITH_MINIMUM = replace(WEIGHS, menu_prices=replace(BY_WEIGHT, min_weight={ARRACHERA: MIN_PLATE}))


def test_a_line_under_the_items_minimum_weight_is_held() -> None:
    """#477 (proposed, the recommended default): a whole plate rung as 1 g ($0.48) is past the
    1 g floor, so an owner may set the least a plate weighs (arrachera 0.1 kg). Under it is held;
    the minimum itself and more go through."""
    held = [SyncFlag.price_changed]

    def with_minimum(qty: str) -> list[SyncFlag]:
        plate = order([line(1, PER_KG, qty, item=3)])
        return merge_order(None, plate, WITH_MINIMUM).result.flags

    assert with_minimum("0.001") == held
    assert with_minimum("0.099999") == held
    assert with_minimum("0.1") == []
    assert with_minimum("0.35") == []


def test_without_a_minimum_the_one_gram_floor_stays() -> None:
    assert weighed(line(1, PER_KG, "0.001", item=3)) == []
    assert weighed(line(1, PER_KG, "0.0009", item=3)) == [SyncFlag.price_changed]


def test_a_minimum_of_another_item_holds_nothing_here() -> None:
    other = replace(BY_WEIGHT, min_weight={TACOS: Decimal("0.25")})
    ctx = replace(WEIGHS, menu_prices=other)
    assert merge_order(None, order([line(1, PER_KG, "0.001", item=3)]), ctx).result.flags == []


def test_its_price_per_kilo_is_still_checked() -> None:
    assert weighed(line(1, 40000, "0.35", item=3)) == [SyncFlag.price_changed]


def test_a_fraction_of_a_plate_not_sold_by_weight_is_still_held() -> None:
    assert weighed(line(1, 12000, "0.5")) == [SyncFlag.price_changed]


def test_open_price_still_checks_nothing() -> None:
    assert weighed(line(1, 38000, "0.75", item=1)) == []


def test_without_the_mark_the_fraction_is_held() -> None:
    """The same arrachera before anyone marks it: #310's rule."""
    unmarked = replace(BY_WEIGHT, by_weight=frozenset())
    ctx = replace(WEIGHS, menu_prices=unmarked)
    held = merge_order(None, order([line(1, PER_KG, "0.35", item=3)]), ctx)
    assert held.result.flags == [SyncFlag.price_changed]
    assert flags(order([line(1, 12000, "0.35")])) == [SyncFlag.price_changed]
