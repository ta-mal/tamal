"""TM-2277 (ERMO, 2027-01-01, "descuento-grupo", waiter loop r155): a percent off the whole bill
may cover only its food ("Solo comida") or only its drinks ("Solo bebidas"). A line's group is
the kind of its menu item when it was rung (`OrderLine.kind`: `drink` is a drink, any other kind
is food; none, from an older tablet, is in neither group). The percent comes off the group's lines
only and is shared over them alone, rounded once; a line outside the group keeps its price."""

import datetime as dt
from decimal import Decimal
from uuid import UUID

import pytest
from build_vectors import check, disc, line, order, pay
from pydantic import ValidationError

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.money import compute_order, order_discount_base


def _coupon(scope: str | None, *, percent: str = "20", cap: int | None = None) -> p.Discount:
    return disc("percent", percent=percent, cap=cap, scope=scope)


def _bill(scope: str | None, **kw: object) -> p.Order:
    """Gringa $85.00 + Tacos de bistec $75.00 + Cerveza $45.00 = $205.00, $45.00 of it drinks."""
    lines = [
        line(1, 8500, kind="dish"),
        line(2, 7500, kind="dish"),
        line(3, 4500, kind="drink"),
    ]
    return order(lines, discount=_coupon(scope), **kw)  # type: ignore[arg-type]


def test_twenty_percent_of_only_the_food_takes_32_pesos_off_205() -> None:
    result = compute_order(_bill("food"))
    assert result.totals.discount == 3200
    assert result.totals.total == 17300
    by_id = {x.id: x.amounts for x in result.lines}
    beer = result.lines[2]
    assert by_id[beer.id].discount == 0 and by_id[beer.id].net == 4500
    assert by_id[result.lines[0].id].discount + by_id[result.lines[1].id].discount == 3200
    assert order_discount_base(result) == 16000


def test_only_the_drinks_takes_the_percent_of_the_drinks_alone() -> None:
    result = compute_order(_bill("drinks"))
    assert result.totals.discount == 900
    assert [x.amounts.discount for x in result.lines] == [0, 0, 900]


def test_no_scope_is_the_whole_bill_as_before() -> None:
    assert compute_order(_bill(None)).totals.discount == 4100


def test_odd_centavos_round_once_and_share_over_the_group_only() -> None:
    # 15 % of $33.33 + $33.34 = 1000.05 centavos, rounded once to 1000; a $45.01 drink keeps all.
    lines = [line(1, 3333, kind="dish"), line(2, 3334, kind="combo"), line(3, 4501, kind="drink")]
    result = compute_order(order(lines, discount=_coupon("food", percent="15")))
    assert result.totals.discount == 1000
    assert [x.amounts.discount for x in result.lines] == [500, 500, 0]
    assert result.totals.total == 3333 + 3334 + 4501 - 1000


def test_a_group_with_no_lines_takes_nothing_and_keeps_every_price() -> None:
    lines = [line(1, 8500, kind="dish"), line(2, 7500, kind="other")]
    result = compute_order(order(lines, discount=_coupon("drinks")))
    assert result.totals.discount == 0
    assert result.totals.total == 16000
    assert order_discount_base(result) == 0


def test_a_line_from_an_older_tablet_is_in_neither_group() -> None:
    lines = [line(1, 8500, kind="dish"), line(2, 4500)]
    assert compute_order(order(lines, discount=_coupon("food"))).totals.discount == 1700
    assert compute_order(order(lines, discount=_coupon("drinks"))).totals.discount == 0


def test_the_cap_holds_the_group_percent_too() -> None:
    bill = order([line(1, 8500, kind="dish"), line(2, 4500, kind="drink")])
    capped = bill.model_copy(update={"discount": _coupon("food", percent="50", cap=3000)})
    assert compute_order(capped).totals.discount == 3000


def test_a_dish_with_its_own_discount_gives_the_group_what_is_left_of_it() -> None:
    lines = [
        line(1, 10000, kind="dish", discount=disc("percent", percent="10")),
        line(2, 4500, kind="drink"),
    ]
    result = compute_order(order(lines, discount=_coupon("food")))
    assert result.totals.discount == 1000 + 1800  # 10 % first, then 20 % of the $90.00 left
    assert result.lines[1].amounts.discount == 0


def test_split_by_item_after_a_group_discount_adds_up_to_the_bill() -> None:
    lines = [
        line(1, 8500, kind="dish", check_n=1),
        line(2, 7500, kind="dish", check_n=2),
        line(3, 4500, kind="drink", check_n=2),
    ]
    bill = order(lines, checks=[check(1), check(2)], split="by_item", discount=_coupon("food"))
    result = compute_order(bill)
    totals = sorted(result.checks, key=lambda c: c.seq)
    assert [c.totals.discount for c in totals] == [1700, 1500]
    assert sum(c.totals.total for c in totals) == result.totals.total == 17300


def test_equal_split_after_a_group_discount_adds_up_to_the_bill() -> None:
    result = compute_order(
        _bill("food", checks=[check(1, (1, 2)), check(2, (2, 2))], split="equal")
    )
    assert [c.totals.total for c in result.checks] == [8650, 8650]
    paid = compute_order(
        _bill(
            "food",
            checks=[check(1, (1, 2)), check(2, (2, 2))],
            split="equal",
            payments=[pay(1, 1, "cash", 8650)],
        )
    )
    assert [c.status for c in paid.checks] == [p.CheckStatus.paid, p.CheckStatus.open]


def test_scope_is_only_for_the_orders_discount() -> None:
    with pytest.raises(ValidationError):
        line(1, 8500, kind="dish", discount=_coupon("food"))


def test_scope_is_only_for_a_percent() -> None:
    with pytest.raises(ValidationError):
        disc("amount", amount=1000, scope="food")
    with pytest.raises(ValidationError):
        disc("courtesy", scope="drinks")


def test_the_manager_proof_signs_the_group() -> None:
    at = dt.datetime(2027, 1, 1, 12, tzinfo=dt.UTC)
    staff, device, order_id = UUID(int=1), UUID(int=2), UUID(int=3)

    def message(scope: str | None) -> bytes:
        return pin.discount_authorization_message(
            staff,
            device,
            "order_discount",
            order_id,
            at,
            "percent",
            percent=Decimal(20),
            cap=3200,
            scope=scope,
            reason_code="promo",
        )

    assert (
        pin.discount_value("percent", Decimal(20), None, cap=3200, scope="food") == "20/3200@food"
    )
    assert pin.discount_value("percent", Decimal(20), None) == "20"  # no group: as before
    key = b"k" * 32
    proof = pin.prove(key, message("food"))
    assert pin.verify(key, message("food"), proof)
    assert not pin.verify(key, message(None), proof)
    assert not pin.verify(key, message("drinks"), proof)
    with pytest.raises(ValueError):
        pin.discount_value("amount", None, 500, scope="food")
