"""#1930 (proposed, recommended default "platillo-libre"): a dish not on the menu.

The catalog has one hidden item (`MenuItem.off_menu`); a line of it carries the name and the unit
price the waiter typed. Like an open price it has the 1 peso floor, no fraction of a plate and
the tax rate checked; above the location's limit (`off_menu_pin_above`, a unit) it also needs a
manager's proven `price_approval`. A line that fails is STORED and flagged `price_changed`, never
refused. An approval lifts the upper limit only, never the 1 peso floor. Its price is not
compared with any menu price.
"""

from dataclasses import replace
from decimal import Decimal as D
from uuid import UUID

import pytest
from pos_documents import (
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    line,
    order,
    pin_session,
)
from test_flags_shifts_and_push import push_with
from test_price_approval import CASHIER

from tamal_contracts import pos as p
from tamal_contracts.catalog import OFF_MENU_PIN_ABOVE
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import StoredDocuments, merge_order, merge_push
from tamal_pos_core.context import MenuPrices
from tamal_pos_core.prices import OPEN_PRICE_FLOOR

FREE = ITEMS[5]
"""The catalog's one "Fuera de menú" item."""
ANA = pin_session(1, WAITER, t=0)
PRICES = MenuPrices(price_on=lambda *_: None, open_price=frozenset({FREE}), off_menu=[FREE])
CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    pin_sessions=[ANA],
    menu_item_ids=[FREE],
    menu_prices=PRICES,
)
LIMIT = OFF_MENU_PIN_ABOVE


def dish(
    price: int, qty: str = "1", *, who: UUID | None = None, proof_price: int | None = None
) -> p.OrderLine:
    """A line of the off-menu item at `price`, named by the waiter; allowed by `who` when given
    (a proof made for `proof_price`, the line's own when None)."""
    base = line(1, price, qty, item=5).model_copy(update={"name": "Quesadillas de flor"})
    if who is None:
        return base
    proof = authorization(
        who, "line_price", base.id, price=proof_price if proof_price is not None else price
    )
    approval = p.LinePriceApproval(at=at(0), authorized_by=who, authorization_proof=proof)
    return base.model_copy(update={"price_approval": approval})


def flags(document: p.Order, ctx: object = CHECKED) -> list[SyncFlag]:
    merged = merge_order(None, document, ctx)  # type: ignore[arg-type]
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def test_the_item_defaults_to_the_contracts_limit() -> None:
    assert MenuPrices(price_on=lambda *_: None).off_menu_pin_above == LIMIT == 30000


@pytest.mark.parametrize("price", [OPEN_PRICE_FLOOR, 9500, LIMIT])
def test_a_price_up_to_the_limit_needs_no_pin(price: int) -> None:
    assert flags(order([dish(price)])) == []


def test_above_the_limit_without_an_approval_is_stored_and_flagged_not_refused() -> None:
    merged = merge_push(push_with([ANA], order([dish(35000)])), StoredDocuments(), CHECKED)
    result = merged.results[1]
    assert (result.outcome, result.flags) == (PushOutcome.applied, [SyncFlag.price_changed])
    assert merged.orders[0].lines[0].price == 35000  # the sale is kept as rung


def test_above_the_limit_with_a_managers_proven_approval_goes_through() -> None:
    assert flags(order([dish(LIMIT + 1, who=MANAGER)])) == []
    assert flags(order([dish(35000, who=MANAGER)])) == []


def test_an_approval_by_someone_who_may_not_discount_is_not_one() -> None:
    assert SyncFlag.price_changed in flags(order([dish(35000, who=CASHIER)]))


def test_an_approval_that_does_not_check_is_held_and_unverified() -> None:
    # the proof signs another price than the line's
    got = flags(order([dish(35000, who=MANAGER, proof_price=34000)]))
    assert got == [SyncFlag.identity_unverified, SyncFlag.price_changed]


def test_the_limit_is_the_locations() -> None:
    low = replace(CHECKED, menu_prices=replace(PRICES, off_menu_pin_above=5000))
    assert flags(order([dish(5000)]), low) == []
    assert flags(order([dish(5001)]), low) == [SyncFlag.price_changed]
    assert flags(order([dish(5001, who=MANAGER)]), low) == []


@pytest.mark.parametrize("price", [0, 1, OPEN_PRICE_FLOOR - 1])
def test_under_a_peso_is_flagged_even_with_a_managers_approval(price: int) -> None:
    assert SyncFlag.price_changed in flags(order([dish(price)]))
    assert SyncFlag.price_changed in flags(order([dish(price, who=MANAGER)]))


def test_a_line_that_charges_under_a_peso_is_flagged() -> None:
    # 1 peso a unit, but a money-off option takes it under the floor in all
    cheap = dish(OPEN_PRICE_FLOOR).model_copy(
        update={
            "modifiers": [
                p.LineModifier(
                    group_id=UUID(int=1), option_id=UUID(int=2), name="Menos", price_delta=-50
                )
            ]
        }
    )
    assert SyncFlag.price_changed in flags(order([cheap]))


@pytest.mark.parametrize("qty", ["0.5", "1.5", "2.25"])
def test_a_fraction_of_a_plate_is_flagged_even_approved(qty: str) -> None:
    assert SyncFlag.price_changed in flags(order([dish(9500, qty)]))
    assert SyncFlag.price_changed in flags(order([dish(9500, qty, who=MANAGER)]))


def test_the_tax_rate_is_checked_like_any_line() -> None:
    taxed = replace(CHECKED, menu_prices=replace(PRICES, tax_rate_on=lambda *_: D("0.08")))
    assert flags(order([dish(9500)]), taxed) == [SyncFlag.price_changed]  # line says 0.16


def test_its_price_is_not_compared_with_a_menu_price() -> None:
    priced = replace(CHECKED, menu_prices=replace(PRICES, price_on=lambda *_: 1200))
    assert flags(order([dish(9500)]), priced) == []


def test_another_items_line_above_the_limit_is_not_this_rules() -> None:
    other = ITEMS[6]
    ctx = replace(
        CHECKED,
        menu_item_ids=[FREE, other],
        menu_prices=replace(PRICES, price_on=lambda *_: 35000),
    )
    assert flags(order([line(2, 35000, item=6)]), ctx) == []


def test_totals_are_right_in_centavos() -> None:
    merged = merge_push(push_with([ANA], order([dish(9500, "2")])), StoredDocuments(), CHECKED)
    assert merged.results[1].flags == []
    stored = merged.orders[0]
    assert stored.lines[0].amounts.gross == 19000
    assert stored.totals.gross == 19000
