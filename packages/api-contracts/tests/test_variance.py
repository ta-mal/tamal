"""TM-208: which differences of a count are over the tolerance, and that every total adds up."""

import datetime as dt
from decimal import Decimal as D
from uuid import UUID, uuid4

import pytest

from tamal_contracts.common import BaseUnit
from tamal_contracts.inventory import VarianceLine
from tamal_contracts.variance import over_tolerance, variance

KITCHEN, BAR = uuid4(), uuid4()


@pytest.mark.parametrize(
    ("expected", "difference", "over"),
    [
        ("1000", "-30", False),  # exactly 3 % is inside
        ("1000", "-30.000001", True),
        ("1000", "30.000001", True),  # a surplus too
        ("1000", "0", False),
        ("0", "0", False),
        ("0", "5", True),  # nothing was expected: there is no percentage to forgive
        ("-500", "500", True),  # sold more than was received
        ("-500", "0", False),
        ("0.5", "-0.02", True),  # a percentage, however little it is
    ],
)
def test_more_than_the_tolerance_of_what_was_expected(
    expected: str, difference: str, over: bool
) -> None:
    assert over_tolerance(D(expected), D(difference), D(3)) is over


def _line(name: str, expected: str, counted: str, value: int | None, area: UUID | None,
          cost: str | None = "0.1") -> VarianceLine:  # fmt: skip
    diff = D(counted) - D(expected)
    return VarianceLine(
        ingredient_id=uuid4(), name=name, base_unit=BaseUnit.g, storage_area_id=area,
        expected_qty=D(expected), counted_qty=D(counted), difference_qty=diff,
        unit_cost=None if cost is None else D(cost), difference_value=value, tolerance_pct=D(3),
        over_tolerance=over_tolerance(D(expected), diff, D(3)), waste_qty=D(0),
    )  # fmt: skip


def test_most_money_first_and_the_areas_add_up_to_the_total() -> None:
    lines = [
        _line("Limón", "100", "200", 1000, None),
        _line("Arroz", "1000", "990", -100, KITCHEN),
        _line("Res", "1000", "800", -2000, KITCHEN),
        _line("Ron", "1000", "500", -5000, BAR),
        _line("Sal", "100", "50", None, BAR, cost=None),
    ]
    got = variance(uuid4(), uuid4(), dt.datetime.now(dt.UTC), lines,
                   [(BAR, "Barra"), (KITCHEN, "Cocina"), (uuid4(), "Bodega")])  # fmt: skip
    assert [x.name for x in got.lines] == ["Ron", "Res", "Arroz", "Sal", "Limón"]
    assert (got.difference_value, got.over_tolerance_value) == (-6100, -6000)
    assert (got.counted_value, got.expected_value) == (24900, 31000)
    assert [(g.name, g.difference_value, g.over_tolerance_value) for g in got.by_area] == [
        ("Barra", -5000, -5000),
        ("Cocina", -2100, -2000),
        ("Sin área", 1000, 1000),
    ]


def test_a_count_with_no_lines_is_all_zeros() -> None:
    got = variance(uuid4(), uuid4(), dt.datetime.now(dt.UTC), [], [])
    assert (got.expected_value, got.difference_value, got.by_area) == (0, 0, [])
