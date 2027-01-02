"""TM-2277 ("descuento-grupo"), reviews rounds 1 and 2: a table merge's copies skip the menu
check (#481), but the kind a copy says decides whether "Solo comida" takes money off it. A copy
backs onto its line only when it says the same kind (`merge_copies.backing_key`); one that says
another kind is a new line, checked against the menu (price and kind), so a beer said to be a
dish is held `price_changed`. An honest copy keeps its line's kind, so a join after the owner
changed the item's kind is not held."""

from dataclasses import replace

from pos_documents import at
from test_flags_merge_copies import A_ID, B_ID, _copy, _held, _merged, _target
from test_flags_price import KNOWS, TACOS

from tamal_contracts import pos as p
from tamal_contracts.catalog import MenuItemKind
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

assert KNOWS.menu_prices is not None
DRINKS = replace(KNOWS, menu_prices=replace(KNOWS.menu_prices, kinds={TACOS: MenuItemKind.drink}))


def _kind(line: p.OrderLine, kind: MenuItemKind | None) -> p.OrderLine:
    return line.model_copy(update={"kind": kind})


def _of_kind(order: p.Order, kind: MenuItemKind | None) -> p.Order:
    return order.model_copy(update={"lines": [_kind(x, kind) for x in order.lines]})


def _flags(
    copy_kind: MenuItemKind | None, source_kind: MenuItemKind | None = None
) -> list[SyncFlag]:
    """B's flags after one push merges A (its taco rung at the old price, of `source_kind`) into
    B with a copy of `copy_kind`; the menu now says the item is a drink."""
    pushed = [_target(_kind(_copy(10), copy_kind)), _of_kind(_merged(), source_kind)]
    request = PushRequest(
        device_id=DRINKS.device_id, location_id=DRINKS.location_id, sent_at=at(200),
        orders=as_json(pushed),
    )  # fmt: skip
    held = {A_ID: _of_kind(_held(), source_kind)}
    result = merge_push(request, StoredDocuments(orders=held), DRINKS)
    (b,) = [r for r in result.results if r.id == B_ID]
    return b.flags


def test_a_copy_that_says_a_drink_is_a_dish_is_held() -> None:
    assert _flags(MenuItemKind.dish) == [SyncFlag.price_changed]
    assert _flags(MenuItemKind.dish, MenuItemKind.drink) == [SyncFlag.price_changed]


def test_a_copy_with_its_lines_kind_is_not_held() -> None:
    assert _flags(None) == []
    assert _flags(MenuItemKind.drink, MenuItemKind.drink) == []


def test_a_join_after_the_owner_changed_the_kind_is_not_held() -> None:
    # rung as a dish; the owner has since marked the item a drink; the copy keeps "dish"
    assert _flags(MenuItemKind.dish, MenuItemKind.dish) == []
