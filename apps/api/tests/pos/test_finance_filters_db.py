"""TM-632: the filters of the three finance lists, against the database.

Tenants of the tests' own (the fixtures of TM-193), fixed dates, never the seed's. Two locations and
two months of rows; each filter alone and combined, with the cursor, the 404 and 422 answers, and the
lists with no filter unchanged.
"""

# ruff: noqa: E501

from typing import Any
from uuid import uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixture `w`)

pytestmark = pytest.mark.db

EXPS, REC, PAY = "/v1/finance/expenses", "/v1/finance/recurring-expenses", "/v1/finance/payroll"


def get(w: World, path: str, **params: Any) -> Any:
    return w.api.get(path, params=params, headers=w.as_(w.mine))


def ids(r: Any) -> list[str]:
    assert r.status_code == 200, r.text
    return [x["id"] for x in r.json()["items"]]


def spend(w: World, loc: Any, day: str, cat: str = "Renta") -> str:
    r = w.api.post(
        EXPS, headers=w.as_(w.mine),
        json={"location_id": str(loc), "category_id": str(w.cat(cat)), "amount": 100,
              "payment_method": "transfer", "business_date": day},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def recurring(w: World, loc: Any, name: str, starts: str, ends: str | None = None) -> str:
    """Stored directly: the API refuses a cost that starts in a closed month."""
    id = w.one(
        """insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, starts_on, ends_on)
           values (%s, %s, %s, %s, 100000, 'monthly', %s, %s) returning id""",
        w.mine.tenant, loc, w.cat("Renta"), name, starts, ends,
    )  # fmt: skip
    return str(id)


def payroll(w: World, loc: Any, first: str, last: str) -> str:
    r = w.api.post(
        PAY, headers=w.as_(w.mine),
        json={"location_id": str(loc), "period_start": first, "period_end": last, "amount": 700000},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


@pytest.fixture(name="spent")
def spent_fixture(w: World) -> dict[str, str]:
    return {
        "a_nov": spend(w, w.loc, "2026-11-30"),
        "a_dec1": spend(w, w.loc, "2026-12-01", "Luz"),
        "a_dec15": spend(w, w.loc, "2026-12-15"),
        "b_nov": spend(w, w.loc2, "2026-11-20"),
        "b_dec": spend(w, w.loc2, "2026-12-10", "Luz"),
    }


# Expenses -------------------------------------------------------------------------------------
def test_no_filter_gives_every_expense(w: World, spent: dict[str, str]) -> None:
    assert sorted(ids(get(w, EXPS))) == sorted(spent.values())


def test_each_expense_filter_alone(w: World, spent: dict[str, str]) -> None:
    assert sorted(ids(get(w, EXPS, location_id=w.loc2))) == sorted([spent["b_nov"], spent["b_dec"]])
    assert sorted(ids(get(w, EXPS, start="2026-12-01"))) == sorted(
        [spent["a_dec1"], spent["a_dec15"], spent["b_dec"]]
    )
    assert sorted(ids(get(w, EXPS, end="2026-11-30"))) == sorted([spent["a_nov"], spent["b_nov"]])
    assert sorted(ids(get(w, EXPS, category_id=w.cat("Luz")))) == sorted(
        [spent["a_dec1"], spent["b_dec"]]
    )


def test_expense_range_is_inclusive_on_both_ends(w: World, spent: dict[str, str]) -> None:
    got = ids(get(w, EXPS, start="2026-11-30", end="2026-12-01"))
    assert sorted(got) == sorted([spent["a_nov"], spent["a_dec1"]])


def test_expense_filters_combined_give_one_location_one_month(
    w: World, spent: dict[str, str]
) -> None:
    got = get(w, EXPS, location_id=w.loc, start="2026-12-01", end="2026-12-31")
    assert sorted(ids(got)) == sorted([spent["a_dec1"], spent["a_dec15"]])
    both = get(
        w, EXPS, location_id=w.loc, start="2026-12-01", end="2026-12-31", category_id=w.cat("Luz")
    )
    assert ids(both) == [spent["a_dec1"]]


def test_expense_filters_work_across_pages_with_the_cursor(w: World) -> None:
    mine = [spend(w, w.loc, f"2026-12-{d:02d}") for d in range(1, 6)]
    for d in range(1, 4):
        spend(w, w.loc2, f"2026-12-{d:02d}")
    spend(w, w.loc, "2026-11-15")
    seen: list[str] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {
            "location_id": w.loc,
            "start": "2026-12-01",
            "end": "2026-12-31",
            "limit": 2,
        }
        if cursor:
            params["cursor"] = cursor
        body = get(w, EXPS, **params).json()
        assert len(body["items"]) <= 2
        seen += [x["id"] for x in body["items"]]
        cursor = body["next_cursor"]
        if cursor is None:
            break
    assert sorted(seen) == sorted(mine) and len(seen) == len(set(seen))


def test_expense_location_out_of_scope_or_of_another_tenant_is_404(w: World) -> None:
    other_loc = uuid4()
    w.admin.execute(
        "insert into public.location (id, tenant_id, name, timezone, business_day_cutoff) values (%s, %s, 'Otra', 'America/Mexico_City', '04:00')",
        (other_loc, w.other.tenant),
    )
    for loc in (other_loc, uuid4()):
        assert get(w, EXPS, location_id=loc).status_code == 404
    limited = w.member("admin", locations=[w.loc])
    r = w.api.get(EXPS, params={"location_id": str(w.loc2)}, headers=w.as_(limited))
    assert r.status_code == 404
    assert (
        w.api.get(EXPS, params={"location_id": str(w.loc)}, headers=w.as_(limited)).status_code
        == 200
    )


def test_expense_start_after_end_is_422_and_equal_dates_are_fine(
    w: World, spent: dict[str, str]
) -> None:
    assert get(w, EXPS, start="2026-12-02", end="2026-12-01").status_code == 422
    assert ids(get(w, EXPS, start="2026-12-01", end="2026-12-01")) == [spent["a_dec1"]]


def test_expense_category_of_another_tenant_is_an_empty_list(
    w: World, spent: dict[str, str]
) -> None:
    theirs = w.admin.execute(
        "select id from public.expense_category where tenant_id = %s limit 1", (w.other.tenant,)
    ).fetchone()
    assert theirs is not None
    assert ids(get(w, EXPS, category_id=theirs[0])) == []
    assert ids(get(w, EXPS, category_id=uuid4())) == []


# Recurring expenses ---------------------------------------------------------------------------
def test_recurring_filters(w: World) -> None:
    open_a = recurring(w, w.loc, "Renta A", "2026-01-01")
    ended_a = recurring(w, w.loc, "Luz A", "2026-01-01", "2026-06-30")
    later_b = recurring(w, w.loc2, "Renta B", "2026-09-01")
    # no filter: the ended one is hidden (it ended before today), as before
    assert sorted(ids(get(w, REC))) == sorted([open_a, later_b])
    assert sorted(ids(get(w, REC, include_inactive="true"))) == sorted([open_a, ended_a, later_b])
    assert sorted(ids(get(w, REC, location_id=w.loc2))) == [later_b]
    assert sorted(ids(get(w, REC, active_on="2026-03-15"))) == sorted([open_a, ended_a])
    assert sorted(ids(get(w, REC, active_on="2026-06-30"))) == sorted(
        [open_a, ended_a]
    )  # ends_on is inclusive
    assert sorted(ids(get(w, REC, active_on="2026-07-01"))) == [open_a]
    assert sorted(ids(get(w, REC, active_on="2026-12-01"))) == sorted([open_a, later_b])
    assert ids(get(w, REC, active_on="2025-12-31")) == []
    assert ids(get(w, REC, location_id=w.loc, active_on="2026-07-01")) == [open_a]


def test_recurring_filters_work_with_the_cursor(w: World) -> None:
    mine = [recurring(w, w.loc, f"Fijo {n}", "2026-01-01") for n in range(5)]
    recurring(w, w.loc2, "Fijo B", "2026-01-01")
    seen: list[str] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {"location_id": w.loc, "active_on": "2026-12-01", "limit": 2}
        if cursor:
            params["cursor"] = cursor
        body = get(w, REC, **params).json()
        seen += [x["id"] for x in body["items"]]
        cursor = body["next_cursor"]
        if cursor is None:
            break
    assert sorted(seen) == sorted(mine)


def test_recurring_location_of_another_tenant_is_404(w: World) -> None:
    assert get(w, REC, location_id=uuid4()).status_code == 404


# Payroll --------------------------------------------------------------------------------------
def test_payroll_filters_keep_the_entries_that_touch_the_range(w: World) -> None:
    nov = payroll(w, w.loc, "2026-11-23", "2026-11-29")
    cross = payroll(w, w.loc, "2026-11-30", "2026-12-06")
    dec = payroll(w, w.loc, "2026-12-07", "2026-12-13")
    b = payroll(w, w.loc2, "2026-12-07", "2026-12-13")
    assert sorted(ids(get(w, PAY))) == sorted([nov, cross, dec, b])
    assert sorted(ids(get(w, PAY, location_id=w.loc2))) == [b]
    assert sorted(
        ids(get(w, PAY, start="2026-12-01", end="2026-12-31", location_id=w.loc))
    ) == sorted([cross, dec])
    assert ids(get(w, PAY, start="2026-12-06", end="2026-12-06", location_id=w.loc)) == [
        cross
    ]  # touches on one day
    assert ids(get(w, PAY, start="2026-11-29", end="2026-11-29", location_id=w.loc)) == [nov]
    assert sorted(ids(get(w, PAY, start="2026-12-07", location_id=w.loc))) == [dec]
    assert sorted(ids(get(w, PAY, end="2026-11-29", location_id=w.loc))) == [nov]
    assert ids(get(w, PAY, start="2027-01-01")) == []


def test_payroll_filters_work_with_the_cursor_and_refuse_bad_input(w: World) -> None:
    weeks = [payroll(w, w.loc, f"2026-12-{d:02d}", f"2026-12-{d + 6:02d}") for d in (1, 8, 15)]
    seen: list[str] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {
            "location_id": w.loc,
            "start": "2026-12-01",
            "end": "2026-12-31",
            "limit": 1,
        }
        if cursor:
            params["cursor"] = cursor
        body = get(w, PAY, **params).json()
        seen += [x["id"] for x in body["items"]]
        cursor = body["next_cursor"]
        if cursor is None:
            break
    assert sorted(seen) == sorted(weeks)
    assert get(w, PAY, start="2026-12-02", end="2026-12-01").status_code == 422
    assert get(w, PAY, location_id=uuid4()).status_code == 404
