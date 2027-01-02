"""TM-2277 ("descuento-grupo"), reviews rounds 1 and 2: a table merge's copies skip the menu
check (#481), but the kind a copy says decides whether "Solo comida" takes money off it. A copy
backs onto its line only when it says the same kind (`merge_copies.backing_key`); one that says
another kind is a new line, checked against the menu (price and kind), so a beer said to be a
dish is held `price_changed`. An honest copy keeps its line's kind, so a join after the owner
changed the item's kind is not held."""

from dataclasses import replace

from pos_documents import at
from test_flags_merge_copies import A_ID, B_ID, OLD, PRICE_NOW, _copy, _held, _merged, _target
from test_flags_price import KNOWS, TACOS

from tamal_contracts import pos as p
from tamal_contracts.catalog import MenuItemKind
from tamal_contracts.money import compute_order
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

assert KNOWS.menu_prices is not None
DRINKS = replace(KNOWS, menu_prices=replace(KNOWS.menu_prices, kinds={TACOS: MenuItemKind.drink}))


def _kind(line: p.OrderLine, kind: MenuItemKind | None) -> p.OrderLine:
    return line.model_copy(update={"kind": kind})


def _of_kind(order: p.Order, kind: MenuItemKind | None, price: int = OLD) -> p.Order:
    lines = [x.model_copy(update={"kind": kind, "price": price}) for x in order.lines]
    return compute_order(order.model_copy(update={"lines": lines}))


def _flags(
    copy_kind: MenuItemKind | None,
    source_kind: MenuItemKind | None = None,
    *,
    price: int = OLD,
) -> list[SyncFlag]:
    """B's flags after one push merges A (its taco rung at `price`, of `source_kind`) into B with
    a copy of `copy_kind`; the menu now says the item is a drink, at `PRICE_NOW`."""
    copy = _kind(_copy(10, price), copy_kind)
    pushed = [_target(copy), _of_kind(_merged(), source_kind, price)]
    request = PushRequest(
        device_id=DRINKS.device_id, location_id=DRINKS.location_id, sent_at=at(200),
        orders=as_json(pushed),
    )  # fmt: skip
    held = {A_ID: _of_kind(_held(), source_kind, price)}
    result = merge_push(request, StoredDocuments(orders=held), DRINKS)
    (b,) = [r for r in result.results if r.id == B_ID]
    return b.flags


def test_a_copy_that_says_a_drink_is_a_dish_is_held() -> None:
    assert _flags(MenuItemKind.dish) == [SyncFlag.price_changed]
    assert _flags(MenuItemKind.dish, MenuItemKind.drink) == [SyncFlag.price_changed]


def test_at_todays_price_the_kind_alone_holds_the_copy() -> None:
    # review round 3: the price matches the menu, so only the kind check can hold it
    assert _flags(MenuItemKind.drink, MenuItemKind.drink, price=PRICE_NOW) == []
    assert _flags(None, None, price=PRICE_NOW) == []
    assert _flags(MenuItemKind.dish, None, price=PRICE_NOW) == [SyncFlag.price_changed]
    assert _flags(MenuItemKind.dish, MenuItemKind.drink, price=PRICE_NOW) == [
        SyncFlag.price_changed
    ]


def test_an_older_tablets_copy_with_no_kind_is_checked_against_the_menu() -> None:
    # a copy that dropped its line's kind is a new line: fine at today's price, held at an old one
    assert _flags(None, MenuItemKind.drink, price=PRICE_NOW) == []
    assert _flags(None, MenuItemKind.drink) == [SyncFlag.price_changed]


def test_a_copy_with_its_lines_kind_is_not_held() -> None:
    assert _flags(None) == []
    assert _flags(MenuItemKind.drink, MenuItemKind.drink) == []


def test_a_join_after_the_owner_changed_the_kind_is_not_held() -> None:
    # rung as a dish; the owner has since marked the item a drink; the copy keeps "dish"
    assert _flags(MenuItemKind.dish, MenuItemKind.dish) == []
