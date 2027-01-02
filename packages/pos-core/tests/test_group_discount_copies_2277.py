"""TM-2277 ("descuento-grupo"), security review round 1: a table merge's copies skip the menu's
price check (#481), but the kind a copy says decides whether "Solo comida" takes money off it. So
a copy whose kind is not its menu item's is held `price_changed` like any new line, and a copy
that says no kind (an older tablet's) or the menu's kind is not."""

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


def _flags(pushed: list[p.Order]) -> list[SyncFlag]:
    request = PushRequest(
        device_id=DRINKS.device_id, location_id=DRINKS.location_id, sent_at=at(200),
        orders=as_json(pushed),
    )  # fmt: skip
    result = merge_push(request, StoredDocuments(orders={A_ID: _held()}), DRINKS)
    (b,) = [r for r in result.results if r.id == B_ID]
    return b.flags


def _kind(line: p.OrderLine, kind: MenuItemKind | None) -> p.OrderLine:
    return line.model_copy(update={"kind": kind})


def test_a_copy_that_says_a_drink_is_a_dish_is_held() -> None:
    assert _flags([_target(_kind(_copy(10), MenuItemKind.dish)), _merged()]) == [
        SyncFlag.price_changed
    ]


def test_a_copy_with_the_menus_kind_or_none_is_not_held() -> None:
    assert _flags([_target(_kind(_copy(10), MenuItemKind.drink)), _merged()]) == []
    assert _flags([_target(_kind(_copy(10), None)), _merged()]) == []
