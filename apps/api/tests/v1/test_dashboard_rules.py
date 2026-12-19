"""TM-1111: the dashboard's pure rules (no database): previous period, change, margin."""

import datetime as dt
from decimal import Decimal

from mermia_api.v1.dashboard import average, change_pct, clamp, margin_pct, previous_range
from tamal_contracts.common import MAX_CENTS


def test_previous_of_a_week_is_the_week_before() -> None:
    assert previous_range(dt.date(2026, 12, 14), dt.date(2026, 12, 19)) == (
        dt.date(2026, 12, 8),
        dt.date(2026, 12, 13),
    )


def test_previous_of_a_day_is_the_day_before() -> None:
    day = dt.date(2026, 12, 19)
    assert previous_range(day, day) == (dt.date(2026, 12, 18), dt.date(2026, 12, 18))


def test_previous_of_a_month_is_the_same_number_of_days_back() -> None:
    assert previous_range(dt.date(2026, 12, 1), dt.date(2026, 12, 31)) == (
        dt.date(2026, 10, 31),
        dt.date(2026, 11, 30),
    )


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
