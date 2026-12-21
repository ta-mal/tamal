"""#1137: run by hand, the mock's open table was opened minutes ago (it read "466 h" on its fixed
day); the tests and the browser suite keep the fixed day."""

import datetime as dt

import pytest

from mermia_fixtures import tamal
from tamal_mock_api import demo, demo_clock
from tamal_mock_api.state import PosState


def open_table(state: PosState) -> dt.datetime:
    (order,) = [o for o in state.open_orders() if o.id == demo.OPEN_ORDER.id]
    return order.opened_at


def test_by_hand_the_open_table_was_opened_minutes_ago(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TAMAL_ENV", "development")
    monkeypatch.delenv(demo_clock.ENV, raising=False)
    before = dt.datetime.now(dt.UTC)
    opened = open_table(PosState())
    age = dt.datetime.now(dt.UTC) - opened
    assert dt.timedelta(minutes=demo_clock.OPEN_MINUTES_AGO - 1) <= age
    assert age <= dt.timedelta(minutes=demo_clock.OPEN_MINUTES_AGO + 2)
    assert before - opened >= dt.timedelta(minutes=demo_clock.OPEN_MINUTES_AGO - 1)


def test_everything_keeps_its_distance_from_the_open_table(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TAMAL_ENV", "development")
    monkeypatch.delenv(demo_clock.ENV, raising=False)
    state = PosState()
    shift = state.open_shifts()[0]
    opened = open_table(state)
    assert shift.opened_at - opened == demo.OPEN_SHIFT.opened_at - demo.OPEN_ORDER.opened_at
    # The business dates moved with the instants, all by the same days.
    (order,) = [o for o in state.open_orders() if o.id == demo.OPEN_ORDER.id]
    assert (
        shift.business_date - demo.OPEN_SHIFT.business_date
        == order.business_date - demo.OPEN_ORDER.business_date
    )


@pytest.mark.parametrize(
    "setting", [("TAMAL_MOCK_DEMO_CLOCK", "fixed"), ("TAMAL_ENV", "production")]
)
def test_tests_and_the_browser_suite_keep_the_fixed_day(
    monkeypatch: pytest.MonkeyPatch, setting: tuple[str, str]
) -> None:
    monkeypatch.setenv("TAMAL_ENV", "development")
    monkeypatch.setenv(*setting)
    assert open_table(PosState()) == demo.OPEN_ORDER.opened_at


def test_the_shift_in_days_follows_the_business_day_cut_off() -> None:
    anchor = demo.OPEN_ORDER.opened_at  # 13:40 on the demo's Tuesday
    # 02:00 local on a later day is still the day before's business day.
    now = dt.datetime(2026, 12, 10, 2, 0, tzinfo=tamal.TZ)
    delta, days = demo_clock.shift_for(now, anchor)
    assert days == 8  # the 9th's business day, from the 1st
    assert anchor + delta == now.replace(minute=0) - dt.timedelta(
        minutes=demo_clock.OPEN_MINUTES_AGO
    )
