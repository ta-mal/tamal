"""TM-210: the money lost, each peso once. Every figure is worked out by hand in its test."""

import datetime as dt
import time
from dataclasses import replace
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid5

import pytest

from tamal_contracts import finance as f
from tamal_contracts.common import BaseUnit
from tamal_contracts.losses import Bought, Counted, Wasted, losses
from tamal_contracts.variance import over_tolerance

NS = UUID(int=210)
A, B = uuid5(NS, "A"), uuid5(NS, "B")
FIRST, LAST = dt.date(2026, 12, 1), dt.date(2026, 12, 31)


def on(day: int, hour: int = 12) -> dt.datetime:
    return dt.datetime(2026, 12, day, hour, tzinfo=dt.UTC)


def count(ing: str, day: int, expected: str, counted: str, cost: str | None = "0.10",
          loc: UUID = A, tolerance: str = "3", unit: str = "g") -> Counted:  # fmt: skip
    diff = D(counted) - D(expected)
    return Counted(
        loc, uuid5(NS, f"count {day} {loc}"), on(day), uuid5(NS, ing), ing, BaseUnit(unit), diff,
        None if cost is None else int(diff * D(cost) * 100),
        over_tolerance(D(expected), diff, D(tolerance)),
    )  # fmt: skip


def waste(ing: str, day: int, qty: str, cost: str = "0.10", loc: UUID = A) -> Wasted:
    value = int(D(qty) * D(cost) * 100)
    return Wasted(loc, uuid5(NS, ing), ing, BaseUnit.g, on(day), D(qty), value)


def buy(ing: str, day: int, qty: str, old: str, new: str, loc: UUID = A, paid: int | None = None
        ) -> Bought:  # fmt: skip
    total = int(D(qty) * D(new) * 100) if paid is None else paid
    return Bought(loc, uuid5(NS, f"{ing} {day}"), on(day).date(), on(day), uuid5(NS, ing), ing,
                  BaseUnit.g, D(qty), total, D(old), D(new))  # fmt: skip


def report(*facts: Any, places: tuple[UUID, ...] = (A,)) -> f.LossReport:
    kinds: tuple[Any, ...] = (Counted, Wasted, Bought)
    counted, wasted, bought = ([x for x in facts if isinstance(x, k)] for k in kinds)
    got = losses(None, FIRST, LAST, places, counted, wasted, bought)
    parts = [p for p in (got.shortage, got.waste, got.price_rises) if p is not None]
    assert all(p.value == sum(x.value for x in p.lines) for p in parts)
    if got.total is not None:
        assert got.total == sum(p.value for p in parts)
    return got


def money(got: f.LossReport) -> tuple[int | None, int, int, int | None]:
    short = None if got.shortage is None else got.shortage.value
    return (short, got.waste.value, got.price_rises.value, got.total)


EMPTY = count("Sal", 1, "100", "100")  # a count that found everything in its place


def test_every_peso_is_counted_once() -> None:
    """Beef cost $0.10 the gram. On the 5th, 1,000 g were bought at $0.15: $50.00 over the old cost.

    - the 3rd, 100 g were wasted at $0.10: $10.00, before the rise, so nothing of it is in it;
    - the 8th, 200 g were wasted at $0.15: $30.00, and $10.00 of them are the rise's;
    - the 10th, a count missed 300 g at $0.15: $45.00, and $15.00 of them are the rise's;
    - the 20th, another found 100 g again: -$15.00, and $5.00 of the rise's go back.

    Missing: 300 - 100 = 200 g, $30.00. Wasted: 300 g, $40.00. The rise: of 1,000 g, 200 + 200 are
    in the other parts, so 600 g at $0.05: $30.00. In all $100.00.

    The other way round: $50.00 paid over the old cost, and at the old cost 200 g missing ($20.00)
    and 300 g wasted ($30.00). $100.00 too: no peso twice, none left out.
    """
    got = report(
        waste("Res", 3, "100"),
        buy("Res", 5, "1000", "0.10", "0.15"),
        waste("Res", 8, "200", "0.15"),
        count("Res", 10, "2000", "1700", "0.15"),
        count("Res", 20, "1000", "1100", "0.15"),
    )
    assert money(got) == (3000, 4000, 3000, 10000)
    assert got.shortage is not None
    (short,), (wasted,), (rise,) = got.shortage.lines, got.waste.lines, got.price_rises.lines
    assert (short.qty, short.times) == (D(200), 2)
    assert (wasted.qty, wasted.times) == (D(300), 2)
    assert (rise.qty, rise.counted_elsewhere_qty) == (D(1000), D(400))


@pytest.mark.parametrize(
    ("old", "new", "value"),
    [("0.10", "0.12", 2000), ("0.666667", "0.8", 13333), ("0.10", "0.119994", 0),
     ("0.10", "0.119995", 1999), ("0", "0.10", 0), ("0.15", "0.10", 0)],
)  # fmt: skip
def test_a_rise_is_a_fifth_or_more(old: str, new: str, value: int) -> None:
    # 0.119995 / 0.10 is 1.19995, and to four decimals 1.2: as the alerts ($119.99 paid)
    assert report(EMPTY, buy("Res", 5, "1000", old, new)).price_rises.value == value


def test_a_rise_is_worth_what_was_paid_not_its_rounded_cost() -> None:
    # 30 kg for $1,000.00 where the kilo cost $25.00: $750.00, so $250.00 more
    assert report(buy("Res", 5, "30000", "0.025", "0.033333", paid=100000)).price_rises.value == (
        25000
    )


@pytest.mark.parametrize(
    ("expected", "counted", "tolerance", "value"),
    [("1000", "970", "3", 0), ("1000", "969.999", "3", 300), ("1000", "970", "2.5", 300),
     ("0", "-5", "3", 50), ("10", "9.6", "3", 0), ("10", "9.5", "3", 5)],
)  # fmt: skip
def test_only_shortages_over_the_tolerance(
    expected: str, counted: str, tolerance: str, value: int
) -> None:
    # exactly the tolerance is inside it, and under half a gram is rounding (as Conteos says)
    got = report(count("Res", 5, expected, counted, tolerance=tolerance))
    assert got.total == value


def test_what_was_found_again_is_taken_off() -> None:
    missed, again = count("Res", 5, "1000", "900"), count("Res", 9, "900", "940")
    assert report(missed, again).total == 1000 - 400
    assert report(missed, count("Res", 9, "900", "1000")).total == 0
    # and more than what was missing pays for nothing else
    got = report(missed, count("Res", 9, "900", "1500"), count("Arroz", 9, "100", "50"))
    assert got.total == 500 and got.shortage is not None
    assert [x.name for x in got.shortage.lines] == ["Arroz"]
    # what was found within the tolerance is not said in Conteos, so not here either
    assert report(missed, count("Res", 9, "1000", "1020")).total == 1000


def test_a_surplus_never_pays_for_another_branch() -> None:
    facts = (
        count("Res", 5, "1000", "900"), count("Res", 5, "1000", "1200", loc=B),
        buy("Res", 2, "1000", "0.05", "0.10"), waste("Res", 6, "300", loc=B),
    )  # fmt: skip
    got = report(*facts, places=(A, B))
    # A: 100 g missing ($10.00) and a rise of 1,000 - 100 g at $0.05 ($45.00). B: 300 g wasted,
    # which A did not buy
    assert money(got) == (1000, 3000, 4500, 8500)
    alone = [report(*(x for x in facts if x.location_id == loc), places=(loc,)) for loc in (A, B)]
    assert got.total == sum(x.total or 0 for x in alone)


def test_two_branches_are_one_line_by_ingredient() -> None:
    got = report(count("Res", 5, "1000", "900"), count("Res", 6, "1000", "800", loc=B),
                 waste("Res", 6, "10"), waste("Res", 7, "20", loc=B), places=(A, B))  # fmt: skip
    assert got.shortage is not None
    for part, qty, value in ((got.shortage, 300, 3000), (got.waste, 30, 300)):
        assert [(x.qty, x.times, x.value) for x in part.lines] == [(D(qty), 2, value)]


def test_a_rise_all_counted_elsewhere_is_nothing_and_never_below() -> None:
    rise = buy("Res", 5, "100", "0.10", "0.20")
    got = report(EMPTY, rise, waste("Res", 6, "100", "0.20"))
    assert money(got) == (0, 2000, 0, 2000) and got.price_rises.lines == []
    got = report(rise, waste("Res", 6, "90", "0.20"), count("Res", 9, "400", "300", "0.20"))
    assert money(got) == (2000, 1800, 0, 3800)


def test_only_what_was_lost_since_the_rise_is_taken_off() -> None:
    rise = buy("Res", 5, "1000", "0.10", "0.20")
    assert report(EMPTY, rise, waste("Res", 4, "100")).price_rises.value == 10000
    assert report(EMPTY, rise, count("Res", 4, "900", "800")).price_rises.value == 10000
    assert report(EMPTY, rise, waste("Arroz", 6, "100")).price_rises.value == 10000
    # an ingredient that is not short in the end is not in the other part: nothing to take off
    got = report(rise, count("Res", 6, "900", "800", "0.20"), count("Res", 7, "1", "101", "0.20"))
    assert money(got) == (0, 0, 10000, 10000)


def test_no_count_has_no_total_and_no_zero() -> None:
    got = report(waste("Sal", 6, "100"), buy("Res", 5, "10", "0.10", "0.20"), places=(A, B))
    assert (got.total, got.shortage, got.waste.value) == (None, None, 1000)
    assert (got.counted_location_ids, got.uncounted_location_ids) == ([], [A, B])


def test_with_one_branch_counted_the_total_is_what_is_known() -> None:
    got = report(count("Res", 5, "1000", "900"), waste("Res", 6, "100", loc=B), places=(A, B))
    assert money(got) == (1000, 1000, 0, 2000)
    assert (got.counted_location_ids, got.uncounted_location_ids) == ([A], [B])


def test_without_a_cost_it_adds_nothing() -> None:
    got = report(count("Sal", 5, "100", "40", None), count("Res", 5, "1000", "900"))
    assert got.total == 1000 and got.shortage is not None
    assert [x.name for x in got.shortage.lines] == ["Res"]


def test_the_most_money_goes_first() -> None:
    got = report(*(waste(n, 5, q) for n, q in (("Ajo", "10"), ("Res", "90"), ("Col", "90"))))
    assert [x.name for x in got.waste.lines] == ["Col", "Res", "Ajo"]


def rises(got: f.LossReport) -> dict[str, tuple[D, int]]:
    """By the new cost: the quantity in the other parts, and the money left."""
    return {str(x.new_unit_cost): (x.counted_elsewhere_qty, x.value) for x in got.price_rises.lines}


TWO = (buy("Res", 2, "1000", "0.10", "0.15"), buy("Res", 4, "1000", "0.15", "0.20"))


def test_a_lost_kilo_comes_off_one_rise_the_newest_first() -> None:
    """1,000 g at $0.15 and 1,000 g at $0.20, where it cost $0.10: $50.00 more, and $50.00 more.

    1,000 g missing at $0.20 are the second purchase's: $200.00 missing, and the first rise's
    $50.00. In all $250.00: the $350.00 paid less the 1,000 g that are left at $0.10.
    """
    assert rises(report(EMPTY, *TWO)) == {"0.15": (D(0), 5000), "0.20": (D(0), 5000)}
    missing = count("Res", 6, "2000", "1000", "0.20")
    got = report(*TWO, missing)
    assert money(got) == (20000, 0, 5000, 25000)
    assert rises(got) == {"0.15": (D(0), 5000)}
    # 1,400 g, some of them wasted: 1,000 g off the second and 400 g off the first, 600 x $0.05
    got = report(*TWO, count("Res", 6, "2000", "1000", "0.20"), waste("Res", 5, "400", "0.20"))
    assert rises(got) == {"0.15": (D(400), 3000)}
    # all of it: nothing is left of either
    assert rises(report(*TWO, count("Res", 6, "2000", "0", "0.20"))) == {}


def test_what_was_lost_at_the_old_cost_is_not_in_the_rise() -> None:
    rise = buy("Res", 5, "1000", "0.10", "0.15")
    # 500 g wasted after it, still at $0.10 (a dish made before): $50.00, and the rise is whole
    got = report(EMPTY, rise, waste("Res", 6, "500", "0.10"))
    assert money(got) == (0, 5000, 5000, 10000)
    assert report(rise, count("Res", 6, "1000", "500", "0.10")).price_rises.value == 5000
    # 3 g at $0.185 are 55.5 centavos, kept as 56: the centavo is no dearer cost
    rise = buy("Res", 5, "1000", "0.185", "0.222")
    old = replace(waste("Res", 6, "3", "0.185"), value=56)
    assert rises(report(EMPTY, rise, old)) == {"0.222": (D(0), 3700)}


def test_a_loss_goes_to_the_rise_it_carries() -> None:
    """100 g wasted at $0.15 after both rises carry the first ($0.10 to $0.15), not the second:
    900 g x $0.05 = $45.00 and the whole $50.00. And the $15.00 of the waste."""
    got = report(EMPTY, *TWO, waste("Res", 6, "100", "0.15"))
    assert rises(got) == {"0.15": (D(100), 4500), "0.20": (D(0), 5000)}
    assert got.total == 1500 + 4500 + 5000


def test_what_was_found_again_is_off_every_rise_once() -> None:
    """1,500 g missing at $0.20 and 700 g found again: 800 g, all of the second purchase, of which
    200 g x $0.05 = $10.00 are left; the first keeps its $50.00."""
    got = report(
        *TWO, count("Res", 6, "2000", "500", "0.20"), count("Res", 8, "500", "1200", "0.20")
    )
    assert rises(got) == {"0.20": (D(800), 1000), "0.15": (D(0), 5000)}
    # and with 300 g found, 1,200 g: the second whole and 200 g of the first, 800 x $0.05
    got = report(
        *TWO, count("Res", 6, "2000", "500", "0.20"), count("Res", 8, "500", "800", "0.20")
    )
    assert rises(got) == {"0.15": (D(200), 4000)}


def test_a_year_of_five_branches_takes_no_time() -> None:
    wasted = [waste(f"i{n % 200}", 1 + n % 28, "10") for n in range(36_000)]
    bought = [buy(f"i{n % 200}", 1 + n % 28, "1000", "0.10", "0.15") for n in range(1_700)]
    began = time.perf_counter()
    report(EMPTY, *wasted, *bought)
    assert time.perf_counter() - began < 2  # 4.5 s when each rise read all the waste
