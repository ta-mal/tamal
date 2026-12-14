"""#462, items 4 and 5 (proposed by ERMO's agent, the recommended default; he had not answered): a
new line with an archived option (an expired "-$50" promo) or with another tax rate than the
menu's on the order's business date raises `price_changed`, as an archived item already does. A
line the server already has is never checked again."""

import datetime as dt
from dataclasses import replace
from decimal import Decimal as D

from pos_documents import CTX, ITEMS, STAFF, T0, line, order
from test_flags_price import EXTRA_CHEESE, EXTRAS, NO_TORTILLA, PRICES, mod, with_mods

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order

TACOS = ITEMS[0]
TODAY = T0.date()
IVA = D("0.16")
CHECKED = replace(
    PRICES,
    archived_options=frozenset({NO_TORTILLA}),
    tax_rate_on=lambda item, day: IVA if day == TODAY else D("0.08"),
)
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS, menu_prices=CHECKED)


def flags(document: p.Order) -> list[SyncFlag]:
    return merge_order(None, document, KNOWS).result.flags


def test_an_archived_option_on_a_new_line_is_flagged() -> None:
    assert flags(order([with_mods(mod(NO_TORTILLA, -500))])) == [SyncFlag.price_changed]
    assert flags(order([with_mods(mod(EXTRA_CHEESE, 1500))])) == []


def test_a_line_at_the_menus_tax_rate_raises_nothing() -> None:
    assert flags(order([line(1, 12000)])) == []
    assert flags(order([line(1, 12000).model_copy(update={"tax_rate": D("0.1600")})])) == []


def test_another_tax_rate_is_flagged() -> None:
    """A border-zone 8 % on a 16 % menu would skew the IVA split, net sales and food cost."""
    eight = line(1, 12000).model_copy(update={"tax_rate": D("0.08")})
    assert flags(order([eight])) == [SyncFlag.price_changed]


def test_the_tax_rate_is_the_one_of_the_orders_business_date() -> None:
    yesterday = TODAY - dt.timedelta(days=1)
    eight = line(1, 11000).model_copy(update={"tax_rate": D("0.08")})
    assert flags(order([eight], business_date=yesterday)) == []


def test_an_open_price_line_is_still_checked_for_its_tax_rate() -> None:
    """#746: open price turns off the price check only; a tablet cannot send IVA 0 on the fish."""
    assert flags(order([line(1, 38000, item=1)])) == []
    fish = line(1, 38000, item=1).model_copy(update={"tax_rate": D("0")})
    assert flags(order([fish])) == [SyncFlag.price_changed]


def test_an_open_price_line_is_still_checked_for_its_options() -> None:
    """#746: the fish may be at any price, but its options are the catalog's."""
    offers = replace(CHECKED, item_groups={**CHECKED.item_groups, ITEMS[1]: frozenset({EXTRAS})})
    ctx = replace(KNOWS, menu_prices=offers)

    def fish(*mods: p.LineModifier) -> p.OrderLine:
        return line(1, 38000, item=1).model_copy(update={"modifiers": list(mods)})

    assert merge_order(None, order([fish(mod(EXTRA_CHEESE, 1500))]), ctx).result.flags == []
    held = merge_order(None, order([fish(mod(EXTRA_CHEESE, -10000))]), ctx)
    assert held.result.flags == [SyncFlag.price_changed]
    held = merge_order(None, order([fish(mod(NO_TORTILLA, -500))]), ctx)  # archived
    assert held.result.flags == [SyncFlag.price_changed]
    # an option of a group the fish does not offer
    assert flags(order([fish(mod(EXTRA_CHEESE, 1500))])) == [SyncFlag.price_changed]


def test_a_stored_line_is_not_checked_again_once_the_option_is_archived() -> None:
    """A table rung with the promo before it expired pays after: not held."""
    before = replace(KNOWS, menu_prices=replace(CHECKED, archived_options=frozenset()))
    first = merge_order(None, order([with_mods(mod(NO_TORTILLA, -500))]), before)
    assert first.result.flags == [] and first.document is not None
    again = merge_order(first.document, first.document, KNOWS)
    assert again.result.flags == []


def test_without_a_tax_rate_reader_the_rate_is_not_checked() -> None:
    unchecked = replace(KNOWS, menu_prices=replace(CHECKED, tax_rate_on=None))
    eight = line(1, 12000).model_copy(update={"tax_rate": D("0.08")})
    assert merge_order(None, order([eight]), unchecked).result.flags == []
