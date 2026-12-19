"""TM-1111: `GET /v1/reports/dashboard` against the database, on the test's OWN tenant (March 2026 of
`test_income_statement_db`: its hand numbers are the literals here). The profit is the income
statement's, for the same range and location; `previous` is the same number of days just before."""

# ruff: noqa: E501

from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)
from pin_session_rig import Pins
from route_rig import auth
from test_income_statement_db import MONTH, month_a, month_b

pytestmark = pytest.mark.db

URL = "/v1/reports/dashboard"
STATEMENT = "/v1/finance/income-statement"


def dash(w: World, start: str, end: str, who: Any = None, **params: Any) -> Any:
    return w.api.get(
        URL, params={"start": start, "end": end} | params, headers=w.as_(who or w.mine)
    )


def statement_profit(w: World, start: str, end: str, **params: Any) -> int:
    r = w.api.get(STATEMENT, params={"start": start, "end": end} | params, headers=w.as_(w.mine))
    assert r.status_code == 200, r.text
    return int(r.json()["total"]["lines"]["net_profit"])


def pct(value: int, previous: int) -> str:
    q = Decimal(100) * (value - previous) / abs(previous)
    return str(q.quantize(Decimal("0.0001"), ROUND_HALF_UP))


def test_the_profit_of_a_week_is_the_income_statements_and_previous_is_the_week_before(
    w: World,
) -> None:
    month_a(w)
    r = dash(w, "2026-03-09", "2026-03-15", location_id=str(w.loc))
    assert r.status_code == 200, r.text
    body = r.json()
    # by hand (test_income_statement_db WEEKS): this week 27241 sales, 4500 cost, 13702 profit; the week before 44500, 10500, -16223
    assert (body["net_sales"]["value"], body["net_sales"]["previous"]) == (27241, 44500)
    assert (body["cost_of_goods"]["value"], body["cost_of_goods"]["previous"]) == (4500, 10500)
    assert (body["net_profit"]["value"], body["net_profit"]["previous"]) == (13702, -16223)
    assert body["net_profit"]["value"] == statement_profit(
        w, "2026-03-09", "2026-03-15", location_id=str(w.loc)
    )
    assert body["net_profit"]["previous"] == statement_profit(
        w, "2026-03-02", "2026-03-08", location_id=str(w.loc)
    )
    assert body["net_profit"]["change_pct"] == pct(13702, -16223)
    assert body["net_sales"]["change_pct"] == pct(27241, 44500)
    assert (body["location_id"], body["start"], body["end"]) == (
        str(w.loc),
        "2026-03-09",
        "2026-03-15",
    )
    assert (
        body["top_items"],
        body["bottom_items"],
        body["open_alerts"],
        body["detected_losses"],
    ) == ([], [], 0, None)
    assert body["quality"]["cogs_basis"] == "theoretical"


def test_the_profit_of_a_single_day_is_the_income_statements(w: World) -> None:
    month_a(w)
    r = dash(w, "2026-03-09", "2026-03-09")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["net_profit"]["value"] == statement_profit(w, "2026-03-09", "2026-03-09")
    assert body["net_profit"]["previous"] == statement_profit(w, "2026-03-08", "2026-03-08")
    assert body["tickets"] == {"value": 1, "previous": 0}  # O5 only
    assert body["average_ticket"]["value"] == body["net_sales"]["value"] == 17241


def test_the_profit_of_one_location_is_the_income_statements_for_that_location(w: World) -> None:
    s = month_a(w)
    month_b(w, s)
    both = dash(w, "2026-03-01", "2026-03-31").json()
    only_b = dash(w, "2026-03-01", "2026-03-31", location_id=str(w.loc2)).json()
    assert only_b["net_profit"]["value"] == statement_profit(
        w, "2026-03-01", "2026-03-31", location_id=str(w.loc2)
    )
    assert both["net_profit"]["value"] == statement_profit(w, "2026-03-01", "2026-03-31")
    assert only_b["net_sales"]["value"] == 10000 and only_b["tickets"]["value"] == 1
    assert both["net_sales"]["value"] == 86741


def test_a_month_has_its_previous_and_change_pct_is_null_when_previous_is_zero(w: World) -> None:
    month_a(w)
    body = dash(w, MONTH["start"], MONTH["end"], location_id=str(w.loc)).json()
    # the 31 days before March 1st (Jan 29 - Feb 28) have no sales, no payroll, no rent
    assert body["net_sales"] == {"value": 76741, "previous": 0, "change_pct": None}
    assert body["net_profit"]["previous"] == 0 and body["net_profit"]["change_pct"] is None
    assert body["gross_margin_pct"]["previous"] is None
    assert body["gross_margin_pct"]["value"] == "78.4991"  # 60241 / 76741 x 100


def test_a_waiter_a_manager_a_cashier_kitchen_and_a_pin_session_get_403(
    w: World, pins: Pins
) -> None:
    for role in ("waiter", "manager", "cashier", "kitchen"):
        r = dash(w, "2026-03-01", "2026-03-07", w.member(role))
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (role, r.text)
    pin = pins.staff_token(pins.session())
    r = pins.api.get(URL, params={"start": "2026-03-01", "end": "2026-03-07"}, headers=auth(pin))
    assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), r.text


def test_a_location_of_another_tenant_is_404(w: World) -> None:
    r = dash(w, "2026-03-01", "2026-03-07", location_id=str(UUID(int=7)))
    assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), r.text
