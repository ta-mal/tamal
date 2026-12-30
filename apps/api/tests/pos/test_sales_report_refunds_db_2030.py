"""TM-2030 (proposed, recommended default; waiter loop r105) against the database.

`GET /v1/reports/sales` by hour and by waiter ("Ventas de hoy") says on its total and on each
row what dish refunds gave back (`dish_refunds`), as the corte's "Devoluciones", so the screen's
"Vendido" (`net_sales - dish_refunds`) is the corte's "Venta neta". The server reads the bills of
the days asked and, as the corte does, those of up to 7 days before with a dish refund: a dish
refunded on Monday of Saturday's bill comes off Monday, in the hour it was given back, and
Saturday stays as it was seen. Every bill is `test_dish_refund_db_1679._bill` ($156 with IVA:
2 Cokes at $30 and 2 quesadillas at $48), closed at 14:22."""

from typing import Any

import pytest
from test_sales_facts_refund_db import DAY, MON, SAT, Shop, shop  # noqa: F401 (the fixture)

from tamal_contracts.finance import SalesReport

pytestmark = pytest.mark.db

PATH = "/v1/reports/sales"
COKE = 3000


def _report(shop: Shop, day: str, group_by: str) -> SalesReport:  # noqa: F811
    got: Any = shop.get(PATH, day, day, group_by=group_by)
    return SalesReport.model_validate(got)


def test_a_dish_refunded_today_of_saturday_s_bill_comes_off_today_in_its_hour(
    shop: Shop,  # noqa: F811
) -> None:
    sat = shop.sell(2 * DAY)
    shop.sell(4 * DAY)
    shop.give_back(sat, [(0, "1")], 4 * DAY + 60)  # Monday 15:00, one Coke

    saturday = _report(shop, SAT, "hour")
    assert (saturday.total.net_sales, saturday.total.dish_refunds) == (15600, 0)
    monday = _report(shop, MON, "hour")
    assert (monday.total.net_sales, monday.total.dish_refunds, monday.total.tickets) == (
        15600, COKE, 1,
    )  # fmt: skip
    assert [(r.key, r.net_sales, r.dish_refunds, r.tickets) for r in monday.rows] == [
        (f"{MON}T14:00", 15600, 0, 1),
        (f"{MON}T15:00", 0, COKE, 0),
    ]
    by_staff = _report(shop, MON, "staff")
    assert by_staff.total == monday.total
    assert sum(r.net_sales - (r.dish_refunds or 0) for r in by_staff.rows) == 15600 - COKE


def test_a_refund_after_midnight_comes_off_the_business_day_that_has_not_ended(
    shop: Shop,  # noqa: F811
) -> None:
    sat = shop.sell(2 * DAY)
    shop.give_back(sat, [(1, "1")], 2 * DAY + 11 * 60)  # Sunday 01:00, before the 05:00 cutoff
    saturday = _report(shop, SAT, "hour")
    assert (saturday.total.net_sales, saturday.total.dish_refunds) == (15600, 4800)
    assert _report(shop, "2026-12-06", "hour").total.dish_refunds == 0
