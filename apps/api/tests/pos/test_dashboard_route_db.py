"""TM-1111: `GET /v1/reports/dashboard` against the database, on the test's OWN tenant (March 2026 of
`test_income_statement_db`: its hand numbers are the literals here). The profit is the income
statement's, for the same range and location; `previous` is the same number of days just before."""

# ruff: noqa: E501

from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)
from pin_session_rig import Pins
from route_rig import auth
from test_income_statement_db import MONTH, Sales, d, month_a, month_b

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


def pct(value: int, previous: int) -> Decimal:
    return (Decimal(100) * (value - previous) / abs(previous)).quantize(
        Decimal("0.0001"), ROUND_HALF_UP
    )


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
    assert (body["net_profit"]["value"], body["net_profit"]["previous"]) == (
        12802,
        -16223,
    )  # TM-1356: 13702 - 900 of waste
    assert body["net_profit"]["value"] == statement_profit(
        w, "2026-03-09", "2026-03-15", location_id=str(w.loc)
    )
    assert body["net_profit"]["previous"] == statement_profit(
        w, "2026-03-02", "2026-03-08", location_id=str(w.loc)
    )
    assert Decimal(body["net_profit"]["change_pct"]) == pct(12802, -16223)
    assert Decimal(body["net_sales"]["change_pct"]) == pct(27241, 44500)
    assert (body["location_id"], body["start"], body["end"]) == (
        str(w.loc),
        "2026-03-09",
        "2026-03-15",
    )
    # this week: O5 Y 17241 (cost 4500) and O6 Z 10000 (no recipe)
    assert [i["name"] for i in body["top_items"]] == ["Platillo Y"]
    assert [i["name"] for i in body["bottom_items"]] == ["Platillo Y", "Platillo Z"]
    # the money lost is in its own report (TM-210)
    assert (body["open_alerts"], body["detected_losses"]) == (0, None)
    assert body["quality"]["cogs_basis"] == "theoretical"


def test_the_profit_of_a_single_day_is_the_income_statements(w: World) -> None:
    month_a(w)
    r = dash(w, "2026-03-09", "2026-03-09")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["net_profit"]["value"] == statement_profit(w, "2026-03-09", "2026-03-09")
    # one day: the same weekday a week before (Mon 2: O1 and O2)
    assert body["net_profit"]["previous"] == statement_profit(w, "2026-03-02", "2026-03-02")
    assert body["tickets"] == {"value": 1, "previous": 2}  # O5 only; O1 and O2 a week before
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
    # the 31 days before March 1st (Feb 1 - Feb 28: same days of the previous month) have no sales, no payroll, no rent
    assert body["net_sales"] == {"value": 76741, "previous": 0, "change_pct": None}
    assert body["net_profit"]["previous"] == 0 and body["net_profit"]["change_pct"] is None
    assert body["gross_margin_pct"]["previous"] is None
    assert Decimal(body["gross_margin_pct"]["value"]) == Decimal("71.4625")  # 54841 / 76741 x 100


def test_a_waiter_a_manager_a_cashier_kitchen_and_a_pin_session_get_403(
    w: World, pins: Pins
) -> None:
    for role in ("waiter", "manager", "cashier", "kitchen"):
        r = dash(w, "2026-03-01", "2026-03-07", w.member(role))
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (role, r.text)
    pin = pins.staff_token(pins.session())
    r = pins.api.get(URL, params={"start": "2026-03-01", "end": "2026-03-07"}, headers=auth(pin))
    assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), r.text


def test_a_location_of_another_tenant_or_an_invented_one_is_404(w: World) -> None:
    foreign = uuid4()
    w.admin.execute(
        "insert into public.location (id, tenant_id, name, timezone) values (%s, %s, 'Ajena', 'America/Mexico_City')",
        (foreign, w.other.tenant),
    )
    for loc in (foreign, uuid4()):
        r = dash(w, "2026-03-01", "2026-03-07", location_id=str(loc))
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), r.text


def test_tickets_follow_the_callers_locations_and_the_tenant(w: World) -> None:
    s = month_a(w)
    month_b(w, s)
    # A has 6 closed tickets in March (the cancelled order is not one), B has 1
    assert dash(w, "2026-03-01", "2026-03-31").json()["tickets"]["value"] == 7
    sub = w.member("admin", locations=[w.loc])
    assert dash(w, "2026-03-01", "2026-03-31", sub).json()["tickets"]["value"] == 6
    assert dash(w, "2026-03-01", "2026-03-31", w.other).json()["tickets"]["value"] == 0
    assert dash(w, "2026-03-01", "2026-03-31", sub, location_id=str(w.loc2)).status_code == 404


def test_a_change_the_contract_cannot_hold_is_null_not_a_500(w: World) -> None:
    s = Sales(w)
    # Thu 5: sales 100 (gross 116) and an expense of 99: profit 1 centavo. Thu 12: sales 10000, profit 10000.
    s.order(w.loc, 5, [{"dish": "X", "gross": 116}])
    w.admin.execute(
        "insert into public.expense (tenant_id, location_id, category_id, amount, business_date) values (%s, %s, %s, 99, %s)",
        (w.mine.tenant, w.loc, w.cat("Otros"), d(5)),
    )
    s.order(w.loc, 12, [{"dish": "X", "gross": 11600}])
    r = dash(w, "2026-03-12", "2026-03-12", location_id=str(w.loc))  # one day: compared to Thu 5
    assert r.status_code == 200, r.text
    profit = r.json()["net_profit"]
    assert (profit["value"], profit["previous"], profit["change_pct"]) == (
        10000,
        1,
        None,
    )  # +999,900 %


# Best and worst dishes (TM-1112), by hand from month_a: the dishes' net sales without IVA, cost = stock movements of their lines ---------
# X: 10000 (O1) + 10000 (O3) + 5000 (O7) = 25000 sales, 3 units, cost 3000 + 3000 + 1500 = 7500 -> margin 17500, food cost 30.0000 %
# Y: 20000 (O2) + 17241 (O5) = 37241 sales (O3's Y is voided), 2 units, cost 4500 (O2) + 4500 - 4500 (O3, sold and returned) + 4500 (O5) = 9000
#    -> margin 28241, food cost 9000 / 37241 = 24.1669 %
# Z (no recipe): 4500 (O1) + 10000 (O6) = 14500 sales, 2 units, margin and food cost null. The three add up to the statement: 76741 and 16500.
def test_best_and_worst_dishes_of_the_month_are_by_margin_and_add_up_to_the_statement(
    w: World,
) -> None:
    month_a(w)
    body = dash(w, MONTH["start"], MONTH["end"], location_id=str(w.loc)).json()
    top, bottom = body["top_items"], body["bottom_items"]

    def pct(v: str | None) -> Decimal | None:  # the wire drops trailing zeros ("30")
        return None if v is None else Decimal(v)

    assert [(i["name"], i["margin"], pct(i["food_cost_pct"])) for i in top] == [
        ("Platillo Y", 28241, Decimal("24.1669")),
        ("Platillo X", 17500, Decimal("30")),
    ]
    assert [(i["name"], i["margin"], pct(i["food_cost_pct"])) for i in bottom] == [
        ("Platillo X", 17500, Decimal("30")),
        ("Platillo Y", 28241, Decimal("24.1669")),
        ("Platillo Z", None, None),  # only 2 dishes have a margin, so Z fills the bottom
    ]
    sales = {i["name"]: (Decimal(i["units"]), i["net_sales"]) for i in bottom}
    assert sales == {
        "Platillo X": (Decimal(3), 25000),
        "Platillo Y": (Decimal(2), 37241),
        "Platillo Z": (Decimal(2), 14500),
    }
    assert sum(v[1] for v in sales.values()) == body["net_sales"]["value"]
    assert body["cost_of_goods"]["value"] == 16500 == (25000 - 17500) + (37241 - 28241)


def test_best_and_worst_dishes_follow_the_location_and_the_tenant(w: World) -> None:
    s = month_a(w)
    month_b(w, s)  # location B: X 10000, cost 2000
    both = dash(w, MONTH["start"], MONTH["end"]).json()
    only_b = dash(w, MONTH["start"], MONTH["end"], location_id=str(w.loc2)).json()
    assert [(i["name"], i["net_sales"], i["margin"]) for i in only_b["top_items"]] == [
        ("Platillo X", 10000, 8000)
    ]
    x = next(i for i in both["top_items"] if i["name"] == "Platillo X")
    assert (x["net_sales"], x["margin"]) == (35000, 25500)  # A's 25000 / 17500 plus B's
    sub = w.member("admin", locations=[w.loc])
    seen = dash(w, MONTH["start"], MONTH["end"], sub).json()
    assert next(i for i in seen["top_items"] if i["name"] == "Platillo X")["net_sales"] == 25000
    assert dash(w, MONTH["start"], MONTH["end"], w.other).json()["top_items"] == []


def test_each_day_of_a_statement_by_day_is_that_days_dashboard(w: World) -> None:
    """TM-214: the daily summary reads its day out of a statement of three weeks by day; its
    figures, the shares of the rent and the payroll included, are the dashboard's to the centavo."""
    month_a(w)
    query = {"start": "2026-03-01", "end": "2026-03-21", "granularity": "day"}
    r = w.api.get(STATEMENT, params=query, headers=w.as_(w.mine))
    assert r.status_code == 200, r.text
    days = r.json()["periods"]
    assert len(days) == 21
    assert any(day["lines"]["net_sales"] for day in days)
    for day in days:
        body = dash(w, day["start"], day["start"]).json()
        for figure in ("net_sales", "cost_of_goods", "net_profit"):
            assert body[figure]["value"] == day["lines"][figure], (day["start"], figure)
