"""TM-2277 (ERMO, 2027-01-01, "descuento-grupo", waiter loop r155): a coupon for 20 % off the
food, not the drinks.

1. "Descuento a la cuenta" may cover only the food or only the drinks (`Discount.scope`); the
   manager's proof signs the group, so a device that widens "Solo comida" to the whole bill keeps
   a proof that no longer checks (`identity_unverified`, stored, never refused).
2. Several dishes with one manager PIN: each dish keeps its own discount fact and its own proof,
   all made from the one PIN; the server checks each one. A dish a waiter discounts with no
   manager is held `permission_missing`, never refused.
3. A line's kind (`OrderLine.kind`) is checked against the menu when first received: a beer said
   to be a dish is held `price_changed`.
"""

from dataclasses import replace

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    authorization,
    discount,
    edit,
    line,
    order,
    pin_session,
)

from tamal_contracts import pos as p
from tamal_contracts.catalog import MenuItemKind
from tamal_contracts.money import compute_order
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.context import MenuPrices
from tamal_pos_core.discount_cap import grew_past_its_pin

GRINGA, TACOS, BEER = 8500, 7500, 4500
DISH, DRINK = ITEMS[0], ITEMS[1]
PRICES = {DISH: GRINGA, DRINK: BEER, ITEMS[2]: TACOS}
MENU = MenuPrices(
    price_on=lambda item, _day: PRICES.get(item),
    kinds={DISH: MenuItemKind.dish, DRINK: MenuItemKind.drink, ITEMS[2]: MenuItemKind.dish},
)
CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    menu_prices=MENU,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)],
)


def _rung(n: int, item: int, price: int, kind: str | None, *, t: float = 0) -> p.OrderLine:
    made = line(n, price, item=item, t=t)
    return made.model_copy(update={"kind": MenuItemKind(kind) if kind else None})


def _table(*extra: p.OrderLine) -> list[p.OrderLine]:
    """Mesa 5: Gringa, Tacos de bistec, Cerveza Corona = $205.00, $45.00 of it the beer."""
    return [
        _rung(1, 0, GRINGA, "dish"),
        _rung(2, 2, TACOS, "dish"),
        _rung(3, 1, BEER, "drink"),
        *extra,
    ]


def _coupon(scope: str | None, *, signed: str | None = "same", t: float = 0) -> p.Discount:
    """Ana's 20 % "Promoción" with Marisol's PIN; the proof signs the group `signed` says."""
    given = discount("20", t=t, by=WAITER, authorized_by=MANAGER).model_copy(
        update={"scope": p.DiscountScope(scope) if scope else None}
    )
    allowed = given
    if signed != "same":
        allowed = given.model_copy(update={"scope": p.DiscountScope(signed) if signed else None})
    bill = order(_table())
    proof = authorization(MANAGER, "order_discount", bill.id, t=t, allowed=allowed)
    return given.model_copy(update={"authorization_proof": proof})


def test_a_food_coupon_with_its_managers_proof_goes_through_clean() -> None:
    bill = order(_table(), discount=_coupon("food"))
    assert bill.totals.discount == 3200
    assert bill.totals.total == 17300
    merged = merge_order(None, bill, CHECKED)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == []


def test_a_proof_for_the_food_does_not_allow_the_whole_bill() -> None:
    widened = order(_table(), discount=_coupon(None, signed="food"))
    merged = merge_order(None, widened, CHECKED)
    assert merged.result.outcome is PushOutcome.applied
    assert SyncFlag.identity_unverified in merged.result.flags


def test_a_proof_for_the_whole_bill_does_not_allow_the_drinks_only() -> None:
    moved = order(_table(), discount=_coupon("drinks", signed=None))
    assert SyncFlag.identity_unverified in merge_order(None, moved, CHECKED).result.flags


def _line_off(made: p.OrderLine, *, proof: bool = True, manager: bool = True) -> p.OrderLine:
    """Ana's 20 % "Promoción" on one dish, with Marisol's PIN (`manager`) and its proof."""
    given = discount("20", by=WAITER, authorized_by=MANAGER if manager else None)
    if manager and proof:
        signed = authorization(MANAGER, "line_discount", made.id, allowed=given)
        given = given.model_copy(update={"authorization_proof": signed})
    return made.model_copy(update={"discount": given})


def test_several_dishes_with_one_pin_each_keep_their_own_discount_and_proof() -> None:
    gringa, tacos, beer = _table()
    bill = order([_line_off(gringa), _line_off(tacos), beer])
    merged = merge_order(None, bill, CHECKED)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == []
    assert merged.document is not None
    offs = [x.amounts.discount for x in merged.document.lines]
    assert offs == [1700, 1500, 0]
    assert merged.document.totals.total == 17300


def test_a_dish_of_the_set_whose_proof_is_missing_is_flagged_never_refused() -> None:
    gringa, tacos, beer = _table()
    bill = order([_line_off(gringa), _line_off(tacos, proof=False), beer])
    merged = merge_order(None, bill, CHECKED)
    assert merged.result.outcome is PushOutcome.applied
    assert SyncFlag.identity_unverified in merged.result.flags


def test_a_waiter_discounting_dishes_with_no_manager_is_held_never_refused() -> None:
    gringa, tacos, beer = _table()
    bill = order([_line_off(gringa, manager=False), _line_off(tacos, manager=False), beer])
    merged = merge_order(None, bill, CHECKED)
    assert merged.result.outcome is PushOutcome.applied
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_beer_said_to_be_a_dish_is_held_like_a_wrong_price() -> None:
    gringa, tacos, _beer = _table()
    lie = _rung(3, 1, BEER, "dish")
    merged = merge_order(None, order([gringa, tacos, lie], discount=_coupon("food")), CHECKED)
    assert merged.result.outcome is PushOutcome.applied
    assert SyncFlag.price_changed in merged.result.flags


def test_a_line_from_an_older_tablet_with_no_kind_is_not_held() -> None:
    gringa, tacos, _beer = _table()
    old = _rung(3, 1, BEER, None)
    assert merge_order(None, order([gringa, tacos, old]), CHECKED).result.flags == []


def _uncapped_food(t_added: float, item: int, price: int, kind: str) -> p.Order:
    bill = order(_table(), discount=_coupon("food", t=10))
    return edit(bill, 20, lines=[*bill.lines, _rung(4, item, price, kind, t=t_added)])


def test_an_uncapped_food_percent_does_not_grow_with_a_drink_added_later() -> None:
    assert not grew_past_its_pin(_uncapped_food(20, 1, BEER, "drink"), STAFF)


def test_an_uncapped_food_percent_grows_with_a_dish_added_later() -> None:
    assert grew_past_its_pin(_uncapped_food(20, 0, GRINGA, "dish"), STAFF)


def test_the_food_coupon_is_shared_over_the_dishes_alone() -> None:
    bill = compute_order(order(_table(), discount=_coupon("food")))
    assert [x.amounts.discount for x in bill.lines] == [1700, 1500, 0]
    assert sum(x.amounts.net for x in bill.lines) == bill.totals.total == 17300
