"""TM-1111: the dashboard's pure rules (no database): previous period, change, margin."""

import datetime as dt
from decimal import Decimal

import pytest

from mermia_api.v1.dashboard import average, change_pct, clamp, margin_pct, previous_range
from tamal_contracts.common import MAX_CENTS

# Shared with `apps/app/src/modules/erp/finance/summary.test.ts`: keep the two tables the same.
PREVIOUS = [
    # (start, end, previous start, previous end)
    (
        "2026-12-19",
        "2026-12-19",
        "2026-12-12",
        "2026-12-12",
    ),  # one day: same weekday, a week before
    ("2026-12-01", "2026-12-01", "2026-11-24", "2026-11-24"),  # one day, even the 1st
    ("2026-12-14", "2026-12-19", "2026-12-07", "2026-12-12"),  # Monday, up to 7 days
    ("2026-12-14", "2026-12-20", "2026-12-07", "2026-12-13"),
    ("2026-06-01", "2026-06-07", "2026-05-25", "2026-05-31"),  # Monday the 1st: the week wins
    ("2026-12-01", "2026-12-19", "2026-11-01", "2026-11-19"),  # from the 1st, in the month
    ("2026-12-01", "2026-12-31", "2026-11-01", "2026-11-30"),  # clipped to the month's end
    ("2026-03-01", "2026-03-31", "2026-02-01", "2026-02-28"),
    ("2027-01-01", "2027-01-15", "2026-12-01", "2026-12-15"),  # across the year
    ("2026-12-02", "2026-12-19", "2026-11-14", "2026-12-01"),  # anything else: same length before
    ("2026-12-14", "2026-12-21", "2026-12-06", "2026-12-13"),  # Monday but 8 days
    ("2026-12-15", "2026-12-24", "2026-12-05", "2026-12-14"),
]


@pytest.mark.parametrize(("start", "end", "p_start", "p_end"), PREVIOUS)
def test_previous_range(start: str, end: str, p_start: str, p_end: str) -> None:
    got = previous_range(dt.date.fromisoformat(start), dt.date.fromisoformat(end))
    assert got == (dt.date.fromisoformat(p_start), dt.date.fromisoformat(p_end))


def test_change_pct_of_the_mockup_profit() -> None:
    assert change_pct(5_065_000, 4_165_000) == Decimal("21.6086")


def test_change_pct_is_null_when_previous_is_zero() -> None:
    assert change_pct(100, 0) is None


def test_change_pct_of_a_fall_is_negative_and_against_the_size_of_previous() -> None:
    assert change_pct(-50, -100) == Decimal("50.0000")
    assert change_pct(50, 100) == Decimal("-50.0000")


def test_margin_pct_is_null_without_sales() -> None:
    assert margin_pct(0, 0) is None


def test_margin_pct_is_gross_profit_over_sales() -> None:
    assert margin_pct(1_000_000, 1_000_000 - 300_000) == Decimal("70.0000")


def test_average_ticket_rounds_half_up_and_is_zero_without_tickets() -> None:
    assert average(1001, 2) == 501
    assert average(100, 0) == 0


def test_clamp_caps_at_max_cents() -> None:
    assert clamp(MAX_CENTS + 5) == MAX_CENTS
    assert clamp(-MAX_CENTS - 5) == -MAX_CENTS


def test_a_pct_the_contract_cannot_hold_is_null() -> None:
    assert change_pct(1_000_000, 1) is None  # +99,999,900 %
    assert change_pct(-1_000_000, 1) is None
    assert margin_pct(1, -1_000_000) is None
    assert change_pct(10_000, 1_000) == Decimal("900.0000")  # the edge that fits
