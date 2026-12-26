"""#1618 (proposed, recommended default, waiter loop r13): a dish shared by two or more checks in
equal parts. Each check pays its part of the dish's total, IVA and discount; the checks are taken
by `seq` and the first takes the leftover centavos (money rule 9)."""

from decimal import Decimal as D

import pytest
from build_vectors import ZERO, _id, check, disc, line, order, pay
from pydantic import ValidationError

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order, line_shares, tip_suggestions


def _by_seq(result: p.Order) -> list[p.Check]:
    return sorted(result.checks, key=lambda c: c.seq)


def _totals(result: p.Order) -> list[int]:
    return [c.totals.total for c in _by_seq(result)]


def _taxes(result: p.Order) -> list[int]:
    return [c.totals.tax for c in _by_seq(result)]


def test_two_checks_share_a_dish_the_first_takes_the_odd_centavo() -> None:
    # $90.01 shared by checks 1 and 2: 45.01 + 45.00; its IVA 12.42 is 6.21 + 6.21.
    result = compute_order(
        order(
            [
                line(1, 10000, check_n=1),
                line(2, 20000, check_n=2),
                line(3, 9001, check_n=1, shares=(1, 2)),
            ],
            checks=[check(1), check(2)],
            split="by_item",
        )
    )
    assert _totals(result) == [14501, 24500]
    assert _taxes(result) == [1379 + 621, 2759 + 621]
    assert sum(_totals(result)) == result.totals.total == 39001
    assert sum(_taxes(result)) == result.totals.tax


def test_three_checks_share_a_dish_the_first_takes_both_leftover_centavos() -> None:
    # $100.00 in 3: 33.34 + 33.33 + 33.33; IVA 13.79 in 3: 4.60 + 4.60 + 4.59.
    result = compute_order(
        order(
            [
                line(1, 1000, check_n=1),
                line(2, 1000, check_n=2),
                line(3, 1000, check_n=3),
                line(4, 10000, check_n=1, shares=(1, 2, 3)),
            ],
            checks=[check(1), check(2), check(3)],
            split="by_item",
        )
    )
    assert _totals(result) == [1000 + 3334, 1000 + 3333, 1000 + 3333]
    assert _taxes(result) == [138 + 460, 138 + 460, 138 + 459]
    assert sum(_totals(result)) == result.totals.total


def test_the_first_check_is_the_lowest_seq_of_those_sharing_not_check_1() -> None:
    # Shared by checks 2 and 3 of three: check 2 takes the odd centavo, check 1 pays nothing.
    result = compute_order(
        order(
            [
                line(1, 1000, rate="0", check_n=1),
                line(2, 1000, rate="0", check_n=2),
                line(3, 1000, rate="0", check_n=3),
                line(4, 4501, rate="0", check_n=2, shares=(2, 3)),
            ],
            checks=[check(1), check(2), check(3)],
            split="by_item",
        )
    )
    assert _totals(result) == [1000, 3251, 3250]


def test_first_by_seq_even_when_the_ids_sort_the_other_way() -> None:
    first, second = _id(1, 2), _id(1, 1)  # the check numbered 1 has the larger id
    checks = [
        p.Check(id=first, seq=1, status=p.CheckStatus.open, totals=ZERO),
        p.Check(id=second, seq=2, status=p.CheckStatus.open, totals=ZERO),
    ]
    shared = line(1, 101, rate="0", check_n=1, shares=(1, 2))
    result = compute_order(order([shared], checks=checks, split="by_item"))
    totals = {c.id: c.totals.total for c in result.checks}
    assert totals == {first: 51, second: 50}
    parts = line_shares(result.lines[0], result.checks)
    assert [(x.check_id, x.part, x.parts, x.total) for x in parts] == [
        (first, 1, 2, 51),
        (second, 2, 2, 50),
    ]


def test_an_order_discount_reaches_the_shared_dish_before_it_is_shared() -> None:
    result = compute_order(
        order(
            [
                line(1, 10000, rate="0", check_n=1),
                line(2, 10001, rate="0", check_n=2, shares=(1, 2)),
            ],
            checks=[check(1), check(2)],
            split="by_item",
            discount=disc("percent", percent="10"),
        )
    )
    # 10 % of 200.01 is 20.00: 10.00 on each dish. The shared one nets 90.01: 45.01 + 45.00.
    assert _totals(result) == [9000 + 4501, 4500]
    assert [c.totals.discount for c in _by_seq(result)] == [1000 + 500, 500]
    assert sum(_totals(result)) == result.totals.total == 18001


def test_tip_and_payment_stay_on_their_check() -> None:
    result = compute_order(
        order(
            [
                line(1, 10000, check_n=1),
                line(2, 20000, check_n=2),
                line(3, 9001, check_n=1, shares=(1, 2)),
            ],
            checks=[check(1), check(2)],
            split="by_item",
            payments=[pay(1, 1, "card", 14501, tip=1450)],
        )
    )
    one, two = _by_seq(result)
    assert tip_suggestions(one.totals.total, [D("10")]) == [1450]
    assert (one.totals.paid, one.totals.tip, one.totals.due, one.status) == (
        14501,
        1450,
        0,
        p.CheckStatus.paid,
    )
    assert (two.totals.paid, two.totals.tip, two.totals.due, two.status) == (
        0,
        0,
        24500,
        p.CheckStatus.open,
    )


def test_an_equal_split_ignores_the_shares() -> None:
    lines = [line(1, 1000, check_n=1), line(2, 1001, check_n=1, shares=(1, 2))]
    checks = [check(1, (1, 2)), check(2, (2, 2))]
    shared = compute_order(order(lines, checks=checks, split="equal"))
    plain = compute_order(order([line(1, 1000), line(2, 1001)], checks=checks, split="equal"))
    assert _totals(shared) == _totals(plain) == [1001, 1000]


def test_a_split_by_seat_leaves_a_shared_dish_out_of_the_dishes_every_check_shares() -> None:
    result = compute_order(
        order(
            [
                line(1, 1000, rate="0", seat=1, check_n=1),
                line(2, 1000, rate="0", seat=2, check_n=2),
                line(3, 1000, rate="0", seat=3, check_n=3),
                line(4, 300, rate="0", check_n=1),  # no seat: every check, 1.00 each
                line(5, 201, rate="0", check_n=2, shares=(2, 3)),  # checks 2 and 3 only
            ],
            checks=[check(1), check(2), check(3)],
            split="by_seat",
        )
    )
    assert _totals(result) == [1100, 1100 + 101, 1100 + 100]


def test_a_voided_shared_dish_adds_nothing() -> None:
    result = compute_order(
        order(
            [line(1, 1000, rate="0"), line(2, 999, rate="0", shares=(1, 2), void=True)],
            checks=[check(1), check(2)],
            split="by_item",
        )
    )
    assert _totals(result) == [1000, 0]


@pytest.mark.parametrize(
    ("check_n", "shares", "why"),
    [
        (1, (1,), "one check is no share"),
        (1, (2, 3), "its own check must be one of them"),
        (1, (1, 9), "a check the order does not have"),
    ],
)
def test_a_share_that_makes_no_sense_is_refused(
    check_n: int, shares: tuple[int, ...], why: str
) -> None:
    with pytest.raises(ValidationError):
        order(
            [line(1, 1000, check_n=check_n, shares=shares)],
            checks=[check(1), check(2), check(3)],
            split="by_item",
        )


def test_a_check_shares_a_dish_once_and_the_ids_come_back_in_order() -> None:
    with pytest.raises(ValidationError):
        line(1, 1000, shares=(1, 1, 2))
    assert line(1, 1000, check_n=2, shares=(3, 2)).share_check_ids == [_id(1, 2), _id(1, 3)]


def test_line_shares_says_so_when_a_sharing_check_is_missing() -> None:
    # A document that skipped the models: the money rules answer ValueError, as documented.
    shared = line(1, 1000, check_n=1, shares=(1, 2))
    with pytest.raises(ValueError, match="not in the order"):
        line_shares(shared, [check(1)])
