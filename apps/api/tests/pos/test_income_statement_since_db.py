"""TM-2233: `IncomeStatement.data_since`, a location's first sale (its first expense or payroll when it never
sold), against the database.

March 2026, the tenant, dishes and helpers of test_income_statement_db.
"""

# ruff: noqa: E501

from typing import Any
from uuid import UUID

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)
from test_income_statement_db import Sales, _payroll, d, get, sr_day

pytestmark = pytest.mark.db

SALE = [{"dish": "X", "gross": 11600}]


def since(w: World, who: Any = None, **params: Any) -> str | None:
    r = get(w, who, **params)
    assert r.status_code == 200, r.text
    value: str | None = r.json()["data_since"]
    return value


def expense(w: World, loc: UUID, day: str) -> None:
    w.admin.execute(
        "insert into public.expense (tenant_id, location_id, category_id, amount, business_date) values (%s, %s, %s, 500, %s)",
        (w.mine.tenant, loc, w.cat("Otros"), day),
    )


def test_it_is_the_first_sale_and_costs_say_it_only_where_nothing_was_ever_sold(w: World) -> None:
    here = {"location_id": str(w.loc)}
    s = Sales(w)
    assert since(w, **here) is None  # C6: nothing recorded
    _payroll(w, w.loc, 18, 24, 700)
    assert since(w, **here) == d(18)
    expense(w, w.loc, d(16))
    assert since(w, **here) == d(16)
    # the payroll of the whole month, and an expense with the year mistyped
    _payroll(w, w.loc, 1, 31, 700)
    expense(w, w.loc, "2020-03-20")
    s.order(w.loc, 20, SALE)
    assert since(w, **here) == d(20)
    s.order(w.loc, 15, SALE)
    assert since(w, **here) == d(15)
    # C3: a later period with nothing in it; C4: one that ended before there was anything
    assert since(w, **here, start="2026-04-01", end="2026-04-30") == d(15)
    assert since(w, **here, start="2025-01-01", end="2025-01-31") is None


@pytest.mark.parametrize("upload", [{"agg": (11_600, None)}, {"items": 11_600}])
def test_imported_sales_count_once_applied_and_a_day_of_zeros_does_not(
    w: World, upload: dict[str, Any]
) -> None:
    s = Sales(w)
    sr_day(s, 5, agg=(0, None), items=0)
    s.order(w.loc, 20, SALE)
    assert since(w) == d(20)
    sr_day(s, 10, **upload)
    assert since(w) == d(10)
    w.admin.execute(
        "update public.import_batch set status = 'rolled_back' where tenant_id = %s and slice_key = 'sr:10'",
        (w.mine.tenant,),
    )
    assert since(w) == d(20)


def test_only_the_bills_the_sales_count_are_a_sale(w: World) -> None:
    s = Sales(w)
    s.order(w.loc, 2, SALE, status="open")
    s.order(w.loc, 3, SALE, facts=False)  # held for review, or left out by the contract's limits
    s.order(w.loc, 4, SALE, status="cancelled")
    voids = s.order(w.loc, 5, SALE)
    w.admin.execute(
        "update public.sale_ticket set voids_only = true where external_id = %s",
        (str(voids["order"]),),
    )
    # waste, and a rent agreed long before the restaurant used Tamal, are no first day either
    s.move(w.loc, "waste", 6, 1, 9)
    w.admin.execute(
        "insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, starts_on) values (%s, %s, %s, 'Renta', 31000, 'monthly', '2020-01-01')",
        (w.mine.tenant, w.loc, w.cat("Renta")),
    )
    assert since(w) is None
    s.order(w.loc, 20, SALE)
    assert since(w) == d(20)


def test_with_several_locations_it_is_the_last_one_to_start_among_those_open_by_the_end(
    w: World,
) -> None:
    s = Sales(w)
    s.order(w.loc, 3, SALE)
    assert since(w) == d(3)  # C5: a location with nothing recorded is left out
    s.order(w.loc2, 15, SALE)
    assert since(w) == d(15)
    # the second one was not open yet, so it does not count
    assert since(w, end=d(14)) == d(3)
    assert since(w, end=d(15)) == d(15)
    assert since(w, end=d(2)) is None
    assert since(w, location_id=str(w.loc)) == d(3)
    assert since(w, location_id=str(w.loc2)) == d(15)
    # C7: one location only, and another tenant's owner
    assert since(w, w.member("admin", locations=[w.loc])) == d(3)
    assert since(w, w.other) is None
