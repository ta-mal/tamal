"""#1695 (proposed, recommended default, waiter loop r26): seats grouped to split what they owe
equally. The dishes that exactly the same checks share are one pool: their net, IVA and discount
are added up and divided once, the checks by `seq` and the first taking the leftover centavos
(money rule 9). What each dish shows on a check (`share_parts`) adds up to that check's part."""

from build_vectors import check, line, order, pay

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order, share_parts


def _by_seq(result: p.Order) -> list[p.Check]:
    return sorted(result.checks, key=lambda c: c.seq)


def _totals(result: p.Order) -> list[int]:
    return [c.totals.total for c in _by_seq(result)]


def _six_seats(prices: tuple[int, ...], paid: int = 2) -> p.Order:
    """A table of six by seat; seats 1 and 2 paid their own dish, seats 3 to 6 are grouped."""
    group = (3, 4, 5, 6)
    lines = [
        line(n, price, seat=n, check_n=n, shares=group if n in group else ())
        for n, price in enumerate(prices, 1)
    ]
    payments = [pay(n, n, "cash", prices[n - 1]) for n in range(1, paid + 1)]
    return order(lines, checks=[check(n) for n in range(1, 7)], split="by_seat", payments=payments)


def test_four_seats_grouped_after_two_paid_split_equally() -> None:
    # $45 + $85 paid; $45 + $45 + $45 + $85 = $220 in four: $55.00 each.
    result = compute_order(_six_seats((4500, 8500, 4500, 4500, 4500, 8500)))
    assert _totals(result) == [4500, 8500, 5500, 5500, 5500, 5500]
    assert [c.totals.due for c in _by_seq(result)] == [0, 0, 5500, 5500, 5500, 5500]
    assert sum(_totals(result)) == result.totals.total


def test_the_group_is_rounded_once_with_the_leftover_centavos_first() -> None:
    # $45.01 x 3 + $85.00 = $220.03 in four: 55.01, 55.01, 55.01, 55.00 (each dish divided alone
    # would give the first check every dish's odd centavo: 55.03, 55.00, 55.00, 55.00).
    result = compute_order(_six_seats((4500, 8500, 4501, 4501, 4501, 8500)))
    assert _totals(result)[2:] == [5501, 5501, 5501, 5500]


def test_three_85_dishes_in_three_are_85_each() -> None:
    lines = [line(n, 8500, check_n=n, shares=(1, 2, 3)) for n in (1, 2, 3)]
    result = compute_order(order(lines, checks=[check(n) for n in (1, 2, 3)], split="by_item"))
    assert _totals(result) == [8500, 8500, 8500]
    assert sum(c.totals.tax for c in result.checks) == result.totals.tax


def test_paid_seats_are_untouched() -> None:
    result = compute_order(_six_seats((4500, 8500, 4501, 4501, 4501, 8500)))
    first, second = _by_seq(result)[:2]
    assert (first.totals.total, first.totals.paid, first.totals.due) == (4500, 4500, 0)
    assert (second.totals.total, second.totals.paid, second.totals.due) == (8500, 8500, 0)
    assert first.status is p.CheckStatus.paid and second.status is p.CheckStatus.paid


def test_each_dish_part_on_a_check_adds_up_to_its_part_of_the_pool() -> None:
    result = compute_order(_six_seats((4500, 8500, 4501, 4501, 4501, 8500)))
    parts = share_parts(result.lines, result.checks)
    for c in _by_seq(result)[2:]:
        mine = [s for shares in parts.values() for s in shares if s.check_id == c.id]
        assert len(mine) == 4
        assert sum(s.total for s in mine) == c.totals.total
        assert sum(s.tax for s in mine) == c.totals.tax
        # Every dish's part is its even split, give or take its own leftover centavo.
        assert all(s.total in (1125, 1126, 2125) for s in mine)


def test_a_dish_shared_alone_keeps_the_rule_of_1618() -> None:
    # A pool of one dish: $90.01 by checks 1 and 2 is 45.01 + 45.00, as before.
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
