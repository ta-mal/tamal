"""TM-1998 (#1998, proposed "falta-motivo"): a closed shift whose count differs from what the drawer
should hold is one `cash_difference` alert, named after who counted and carrying their reason.

The rule is SQL (`migrations/20261230070000_alert_cash_difference.sql`); the mock's twin is
`tamal_mock_api.cash_alerts`. Only who holds `reports.read` as well as `alerts.read` reads it.
"""

# ruff: noqa: E501

import datetime as dt
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, world_fixture  # noqa: F401  (fixture)
from test_alerts_route_db import ALERTS, Bell

pytestmark = pytest.mark.db


@pytest.fixture
def b(w: World) -> Bell:
    return Bell(w)


def _closed_shift(
    b: Bell, name: str, counted: int, expected: int, note: str | None, *, ago: dt.timedelta
) -> UUID:
    """A closed shift as a push stores it, counted by a cashier of that name."""
    w = b.w
    staff, shift = uuid4(), uuid4()
    w.admin.execute(
        "insert into public.staff (id, tenant_id, display_name, pos_role) values (%s, %s, %s, 'cashier')",
        (staff, w.mine.tenant, name),
    )
    w.admin.execute(
        "insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at,"
        " opened_by, opening_float, status, closed_at, closed_by, counted_cash, device_expected_cash,"
        " close_note, client_updated_at, change_seq) values (%s, %s, %s, %s, current_date, now() - %s,"
        " %s, 70000, 'closed', now() - %s, %s, %s, %s, %s, now(), 1)",
        (shift, w.mine.tenant, w.loc, uuid4(), ago + dt.timedelta(hours=8), staff, ago, staff,
         counted, expected, note),
    )  # fmt: skip
    return shift


def test_a_short_drawer_is_an_alert_with_its_reason(b: Bell) -> None:
    shift = _closed_shift(b, "Beto", 65000, 70000, "Cambio mal dado", ago=dt.timedelta(hours=20))
    alert = b.one("cash_difference")
    assert alert["title_es"] == "Caja de Beto: falta $50.00"
    assert alert["body_es"] == "Cambio mal dado"
    assert (alert["subject_kind"], alert["subject_id"]) == ("shift", str(shift))
    assert (alert["location_id"], alert["status"], alert["level"]) == (str(b.w.loc), "open", "5000")
    data = alert["data"]
    assert (data["counted_cash"], data["expected_cash"], data["difference"]) == (
        65000,
        70000,
        -5000,
    )
    assert (data["staff_name"], data["note"]) == ("Beto", "Cambio mal dado")
    # the shift's own document carries the reason
    (listed,) = [
        s
        for s in b.ok("GET", "/v1/shifts", params={"location_id": str(b.w.loc)})["items"]
        if s["id"] == str(shift)
    ]
    assert listed["close"]["note"] == "Cambio mal dado"
    # seen, and it stays the same alert
    assert b.see(alert)["status"] == "acknowledged"
    assert b.one("cash_difference")["id"] == alert["id"]


def test_an_even_drawer_and_an_old_one_are_none(b: Bell) -> None:
    _closed_shift(b, "Ana", 70000, 70000, None, ago=dt.timedelta(hours=20))
    _closed_shift(b, "Luis", 60000, 70000, None, ago=dt.timedelta(days=8))
    assert b.alerts(kind="cash_difference") == []


def test_without_a_reason_it_says_so_and_over_is_sobra(b: Bell) -> None:
    _closed_shift(b, "Rosa", 71250, 70000, None, ago=dt.timedelta(hours=5))
    alert = b.one("cash_difference")
    assert alert["title_es"] == "Caja de Rosa: sobra $12.50"
    assert alert["body_es"] == "Sin motivo."


def test_who_cannot_read_shift_money_gets_no_such_alert(b: Bell) -> None:
    _closed_shift(b, "Beto", 65000, 70000, None, ago=dt.timedelta(hours=20))
    assert len(b.alerts(b.w.member("manager"), kind="cash_difference")) == 1
    for role in ("waiter", "cashier", "kitchen"):
        assert b.call("GET", ALERTS, b.w.member(role)).status_code == 403
    assert b.alerts(b.w.other, kind="cash_difference") == []
