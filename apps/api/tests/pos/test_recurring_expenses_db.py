"""TM-194: fixed monthly costs over the API, against the database (the spreading itself is pgTAP,
`supabase/tests/99_recurring_expenses.test.sql`).

Everything runs in tenants of the tests' own (the fixtures of TM-193), never the seed's.

- A change of amount from a later day splits the cost in two rows; the month is the sum of both.
- Closed months (before the location's current business month) are never rewritten: a change
  that reaches one is 422 and the cost of those months stays as it was.
- Without `applies_from` the change starts today; a cost that has not started changes in place.
- DELETE of a started cost ends it yesterday (days before yesterday stay); one not started is removed.
- A biweekly cost splits only at a block start of the old one.
- The dates that depend on today are built from the location's business month, so no test
  depends on the day it runs.
- A waiter, a manager and a PIN session get 403; another tenant 404; an old version 409; the
  Idempotency-Key replays.
"""

# ruff: noqa: E501

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)
from pin_session_rig import Pins
from route_rig import auth

pytestmark = pytest.mark.db

REC = "/v1/finance/recurring-expenses"


def make(w: World, **over: Any) -> Any:
    """POST a cost; it starts the first day of the current business month unless told."""
    cur = months_from(today(w), 0)
    body = {"location_id": str(w.loc), "category_id": str(w.cat("Renta")), "name": "Renta",
            "amount": 3000000, "starts_on": str(cur), **over}  # fmt: skip
    return w.api.post(REC, json=body, headers=w.as_(w.mine))


def past(w: World, starts_on: dt.date, ends_on: dt.date | None = None, **over: Any) -> Any:
    """A cost that started in a closed month: the API refuses to create one, so it is stored directly."""
    cols = {"amount": 3000000, "period": "monthly", **over}
    id = w.one(
        """insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, starts_on, ends_on)
           values (%s, %s, %s, 'Renta', %s, %s::app.recurring_period, %s, %s) returning id""",
        w.mine.tenant, w.loc, w.cat("Renta"), cols["amount"], cols["period"], starts_on, ends_on,
    )  # fmt: skip
    r = w.api.get(f"{REC}/{id}", headers=w.as_(w.mine))
    assert r.status_code == 200, r.text
    return r


def month(w: World, first: str, last: str) -> int:
    got: int = w.one(
        "select coalesce(sum(amount), 0)::bigint from app.daily_fixed_cost(%s, %s, %s, %s)",
        w.mine.tenant, w.loc, first, last,
    )  # fmt: skip
    return got


def today(w: World) -> dt.date:
    got: dt.date = w.one("select app.menu_business_day(%s, %s)", w.mine.tenant, w.loc)
    return got


def months_from(day: dt.date, k: int) -> dt.date:
    """The first day of the month `k` months from `day`'s."""
    n = day.year * 12 + day.month - 1 + k
    return dt.date(n // 12, n % 12 + 1, 1)


def month_days(first: dt.date) -> int:
    return (months_from(first, 1) - first).days


def half_up(amount: int, covered: int, whole: int) -> int:
    return (2 * amount * covered + whole) // (2 * whole)


def refused(w: World, id: str, body: dict[str, Any], field: str | None = None) -> Any:
    """A PATCH that is 422 (and says which field), and changes nothing."""
    before = w.one("select version from public.recurring_expense where id = %s", id)
    r = w.api.patch(f"{REC}/{id}", json=body, headers=w.as_(w.mine))
    assert r.status_code == 422, (body, r.text)
    if field:
        assert r.json()["error"]["details"][0]["field"] == field, r.text
    assert w.one("select version from public.recurring_expense where id = %s", id) == before
    return r


def test_a_cost_is_created_read_listed_and_audited(w: World) -> None:
    h = w.as_(w.mine)
    r = make(w)
    assert r.status_code == 201, r.text
    e = r.json()
    assert (e["amount"], e["period"], e["proration"], e["ends_on"], e["version"]) == (
        3000000, "monthly", "open_days", None, 1
    )  # fmt: skip
    assert w.api.get(f"{REC}/{e['id']}", headers=h).json() == e
    assert e["id"] in [x["id"] for x in w.api.get(REC, headers=h).json()["items"]]
    assert w.audits(UUID(e["id"])) == ["recurring_expense.created"]
    # the current month at 30,000: 3,000,000 centavos, the live check of the ticket
    cur = months_from(today(w), 0)
    assert month(w, str(cur), str(months_from(cur, 1) - dt.timedelta(days=1))) == 3000000


def test_ending_mid_month_charges_only_the_covered_days_and_keeps_the_days_before_the_last(
    w: World,
) -> None:
    make(w, starts_on="2099-02-01", ends_on="2099-02-03")
    assert month(w, "2099-02-01", "2099-02-02") == 2 * 107142  # the uncut day: floor(3000000 / 28)
    assert month(w, "2099-02-01", "2099-02-28") == half_up(3000000, 3, 28) == 321429


def test_a_change_on_the_15th_of_the_current_month_splits_it_in_two_and_the_total_is_the_sum(
    w: World,
) -> None:
    h = w.as_(w.mine)
    cur = months_from(today(w), 0)
    prev = months_from(cur, -1)
    old = past(w, prev).json()
    before = month(w, str(prev), str(cur - dt.timedelta(days=1)))
    split = cur + dt.timedelta(days=14)
    r = w.api.patch(
        f"{REC}/{old['id']}",
        json={"amount": 6200000, "applies_from": str(split), "version": 1}, headers=h,
    )  # fmt: skip
    assert r.status_code == 200, r.text
    new = r.json()
    assert new["id"] != old["id"]
    assert (new["amount"], new["starts_on"], new["ends_on"], new["name"], new["version"]) == (
        6200000, str(split), None, "Renta", 1
    )  # fmt: skip
    ended = w.api.get(f"{REC}/{old['id']}", headers=h).json()
    assert (ended["amount"], ended["ends_on"], ended["version"]) == (
        3000000, str(split - dt.timedelta(days=1)), 2
    )  # fmt: skip
    n = month_days(cur)
    last = months_from(cur, 1) - dt.timedelta(days=1)
    part1, part2 = half_up(3000000, 14, n), half_up(6200000, n - 14, n)
    assert month(w, str(cur), str(split - dt.timedelta(days=1))) == part1
    assert month(w, str(split), str(last)) == part2
    assert month(w, str(cur), str(last)) == part1 + part2
    assert month(w, str(prev), str(cur - dt.timedelta(days=1))) == before == 3000000
    assert w.audits(UUID(old["id"])) == [
        "recurring_expense.updated"
    ]  # stored directly: no created row
    assert w.audits(UUID(new["id"])) == ["recurring_expense.created"]


def test_a_change_without_a_date_starts_today_and_a_cost_not_started_changes_in_place(
    w: World,
) -> None:
    h = w.as_(w.mine)
    day = today(w)
    started = past(w, day - dt.timedelta(days=10)).json()
    new = w.api.patch(f"{REC}/{started['id']}", json={"amount": 5000000}, headers=h).json()
    assert new["id"] != started["id"] and new["starts_on"] == str(day)
    assert w.api.get(f"{REC}/{started['id']}", headers=h).json()["ends_on"] == str(
        day - dt.timedelta(days=1)
    )
    future = make(w, starts_on=str(day + dt.timedelta(days=20))).json()
    same = w.api.patch(f"{REC}/{future['id']}", json={"amount": 4000000}, headers=h).json()
    assert (same["id"], same["amount"], same["starts_on"], same["version"]) == (
        future["id"], 4000000, future["starts_on"], 2
    )  # fmt: skip
    # applies_from on the very start day of a cost that has not started is in place too
    r = w.api.patch(
        f"{REC}/{future['id']}", json={"amount": 4100000, "applies_from": future["starts_on"]}, headers=h
    )  # fmt: skip
    assert (r.json()["id"], r.json()["amount"]) == (future["id"], 4100000)
    # a cost starting today has not started either: in place
    t = make(w, starts_on=str(day)).json()
    r = w.api.patch(f"{REC}/{t['id']}", json={"amount": 1234}, headers=h)
    assert (r.json()["id"], r.json()["amount"]) == (t["id"], 1234)


def test_a_closed_month_is_never_rewritten(w: World) -> None:
    h = w.as_(w.mine)
    cur = months_from(today(w), 0)
    q = months_from(cur, -2)
    one = past(w, q).json()
    ended = past(w, q, q + dt.timedelta(days=9)).json()
    closed = (str(q), str(cur - dt.timedelta(days=1)))
    snapshot = month(w, *closed)
    mid = q + dt.timedelta(days=14)
    # an amount from the middle of a closed month, or from the start of the cost, or the last closed day
    refused(w, one["id"], {"amount": 6000000, "applies_from": str(mid)}, "applies_from")
    refused(w, one["id"], {"amount": 6000000, "applies_from": str(q)}, "applies_from")
    r = refused(
        w,
        one["id"],
        {"amount": 6000000, "applies_from": str(cur - dt.timedelta(days=1))},
        "applies_from",
    )
    assert "No se pueden cambiar meses cerrados" in r.text
    # an end date inside a closed month, and one that would reopen it
    refused(w, one["id"], {"ends_on": str(q + dt.timedelta(days=9))}, "ends_on")
    refused(w, ended["id"], {"ends_on": None}, "ends_on")
    refused(w, ended["id"], {"ends_on": str(cur + dt.timedelta(days=5))}, "ends_on")
    assert month(w, *closed) == snapshot
    # ending it before the current month moves nothing that is closed; so does a split from its first day
    r = w.api.patch(
        f"{REC}/{one['id']}", json={"ends_on": str(cur - dt.timedelta(days=1))}, headers=h
    )
    assert r.status_code == 200, r.text
    assert month(w, *closed) == snapshot
    two = past(w, months_from(cur, -1)).json()
    last_month = (str(months_from(cur, -1)), str(cur - dt.timedelta(days=1)))
    last_month_before = month(w, *last_month)
    r = w.api.patch(
        f"{REC}/{two['id']}", json={"amount": 6000000, "applies_from": str(cur)}, headers=h
    )
    assert r.status_code == 200, r.text
    assert r.json()["starts_on"] == str(cur)
    assert month(w, *last_month) == last_month_before


def test_applies_from_needs_a_new_amount_and_a_biweekly_cost_splits_on_its_blocks(w: World) -> None:
    h = w.as_(w.mine)
    cur = months_from(today(w), 0)
    q = months_from(cur, -1)
    e = past(w, q).json()
    refused(w, e["id"], {"applies_from": str(cur)}, "applies_from")
    refused(w, e["id"], {"amount": 3000000, "applies_from": str(cur)}, "applies_from")
    w.admin.execute("delete from public.recurring_expense where id = %s", (e["id"],))
    b = past(w, q, period="biweekly", amount=1000001).json()
    block = q + dt.timedelta(
        days=14 * (-(-(cur - q).days // 14))
    )  # the first block start in the current month or later
    r = refused(
        w,
        b["id"],
        {"amount": 2000000, "applies_from": str(block + dt.timedelta(days=1))},
        "applies_from",
    )
    assert str(block + dt.timedelta(days=14)) in r.text
    ok = w.api.patch(
        f"{REC}/{b['id']}", json={"amount": 2000000, "applies_from": str(block)}, headers=h
    )
    assert ok.status_code == 200, ok.text
    assert (ok.json()["starts_on"], ok.json()["period"]) == (str(block), "biweekly")
    # the old row's last block is whole: the days it charges add up to its amount
    assert (
        month(w, str(block - dt.timedelta(days=14)), str(block - dt.timedelta(days=1))) == 1000001
    )


def test_name_category_and_end_are_edited_in_place_and_the_dates_are_checked(w: World) -> None:
    h = w.as_(w.mine)
    cur = months_from(today(w), 0)
    start = months_from(cur, -1)
    e = past(w, start).json()
    end = cur + dt.timedelta(days=9)
    r = w.api.patch(
        f"{REC}/{e['id']}",
        json={"name": "Renta local", "category_id": str(w.cat("Luz")), "ends_on": str(end)},
        headers=h,
    )  # fmt: skip
    assert r.status_code == 200, r.text
    assert (r.json()["id"], r.json()["name"], r.json()["ends_on"], r.json()["version"]) == (
        e["id"], "Renta local", str(end), 2
    )  # fmt: skip
    # ends_on before starts_on, and applies_from outside the row, are 422 and change nothing
    refused(w, e["id"], {"ends_on": str(start - dt.timedelta(days=1))}, "ends_on")
    refused(
        w, e["id"], {"amount": 1, "applies_from": str(start - dt.timedelta(days=1))}, "applies_from"
    )
    refused(
        w, e["id"], {"amount": 1, "applies_from": str(end + dt.timedelta(days=1))}, "applies_from"
    )
    assert make(w, ends_on=str(months_from(today(w), 0) - dt.timedelta(days=1))).status_code == 422
    assert make(w, amount=0).status_code == 422
    assert make(w, category_id=str(uuid4())).status_code == 422
    assert w.one("select amount from public.recurring_expense where id = %s", e["id"]) == 3000000
    # a name of the contract's length (120) is stored
    assert make(w, name="x" * 120).status_code == 201


def test_deleting_a_started_cost_ends_it_yesterday_and_keeps_the_days_before(w: World) -> None:
    h = w.as_(w.mine)
    day = today(w)
    started = past(w, day - dt.timedelta(days=40)).json()
    # every past day but yesterday (the last one covered) stays as it was
    first, last = str(day - dt.timedelta(days=40)), str(day - dt.timedelta(days=2))
    before = month(w, first, last)
    assert w.api.delete(f"{REC}/{started['id']}", headers=h).status_code == 204
    ended = w.api.get(f"{REC}/{started['id']}", headers=h)
    assert ended.json()["ends_on"] == str(day - dt.timedelta(days=1))
    assert month(w, first, last) == before
    assert month(w, str(day), str(day + dt.timedelta(days=40))) == 0
    assert started["id"] not in [x["id"] for x in w.api.get(REC, headers=h).json()["items"]]
    listed = w.api.get(REC, params={"include_inactive": "true"}, headers=h).json()["items"]
    assert started["id"] in [x["id"] for x in listed]
    assert w.audits(UUID(started["id"]))[-1] == "recurring_expense.ended"
    # one that has not started is removed
    future = make(w, starts_on=str(day + dt.timedelta(days=5))).json()
    assert w.api.delete(f"{REC}/{future['id']}", headers=h).status_code == 204
    assert w.api.get(f"{REC}/{future['id']}", headers=h).status_code == 404
    assert w.audits(UUID(future["id"])) == [
        "recurring_expense.created",
        "recurring_expense.deleted",
    ]


def test_an_old_version_is_409_and_the_key_replays_and_writes_once(w: World) -> None:
    h = w.as_(w.mine)
    e = make(w).json()
    ok = w.api.patch(f"{REC}/{e['id']}", json={"name": "Otra", "version": 1}, headers=h)
    assert ok.status_code == 200
    stale = w.api.patch(f"{REC}/{e['id']}", json={"name": "Más", "version": 1}, headers=h)
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "version_conflict")
    k = {**h, "Idempotency-Key": "tm194-key"}
    body = {"location_id": str(w.loc), "category_id": str(w.cat("Luz")), "name": "Luz",
            "amount": 90000, "starts_on": str(months_from(today(w), 0))}  # fmt: skip
    a, b = (w.api.post(REC, json=body, headers=k) for _ in range(2))
    assert (a.status_code, b.status_code, a.json() == b.json()) == (201, 201, True)
    n = "select count(*) from public.recurring_expense where tenant_id = %s and name = 'Luz'"
    assert w.one(n, w.mine.tenant) == 1
    other = w.api.post(REC, json={**body, "amount": 90001}, headers=k)
    assert other.json()["error"]["code"] == "idempotency_conflict"


def test_another_tenant_sees_nothing_and_changes_nothing(w: World) -> None:
    e = make(w).json()
    theirs = w.as_(w.other)
    kws: list[tuple[str, dict[str, Any]]] = [
        ("GET", {}),
        ("PATCH", {"json": {"amount": 1}}),
        ("DELETE", {}),
    ]
    for method, kw in kws:
        r = w.api.request(method, f"{REC}/{e['id']}", headers=theirs, **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), (method, r.text)
    assert e["id"] not in [x["id"] for x in w.api.get(REC, headers=theirs).json()["items"]]
    r = w.api.post(REC, headers=theirs, json={"location_id": str(w.loc), "category_id": str(w.cat("Renta")),
                                              "name": "x", "amount": 1, "starts_on": "2026-12-01"})  # fmt: skip
    assert r.status_code == 404
    assert w.one("select amount from public.recurring_expense where id = %s", e["id"]) == 3000000


def test_a_member_limited_to_one_location_reaches_only_its_costs(w: World) -> None:
    sub = w.member("admin", locations=[w.loc])
    mine, elsewhere = make(w).json(), make(w, location_id=str(w.loc2)).json()
    h = w.as_(sub)
    assert [x["id"] for x in w.api.get(REC, headers=h).json()["items"]] == [mine["id"]]
    assert w.api.get(f"{REC}/{elsewhere['id']}", headers=h).status_code == 404
    assert w.api.delete(f"{REC}/{elsewhere['id']}", headers=h).status_code == 404


def _routes(w: World) -> list[tuple[str, str, dict[str, Any]]]:
    e = uuid4()
    new = {"location_id": str(w.loc), "category_id": str(uuid4()), "name": "R", "amount": 1,
           "starts_on": "2026-12-01"}  # fmt: skip
    return [("GET", REC, {}), ("POST", REC, {"json": new}), ("GET", f"{REC}/{e}", {}),
            ("PATCH", f"{REC}/{e}", {"json": {"amount": 1}}), ("DELETE", f"{REC}/{e}", {})]  # fmt: skip


@pytest.mark.parametrize("role", ["waiter", "manager", "cashier", "kitchen"])
def test_a_role_without_finance_gets_403_and_writes_nothing(w: World, role: str) -> None:
    sub = w.member(role)
    for method, url, kw in _routes(w):
        r = w.api.request(method, url, headers=w.as_(sub), **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (
            role,
            method,
            r.text,
        )
    assert (
        w.one("select count(*) from public.recurring_expense where tenant_id = %s", w.mine.tenant)
        == 0
    )


def test_a_pin_session_gets_403_on_every_route(pins: Pins) -> None:
    pin = pins.staff_token(pins.session())
    for method, url, kw in (("GET", REC, {}), ("POST", REC, {"json": {
            "location_id": str(pins.rig.here), "category_id": str(uuid4()), "name": "R",
            "amount": 1, "starts_on": "2026-12-01"}}), ("GET", f"{REC}/{uuid4()}", {}),
            ("PATCH", f"{REC}/{uuid4()}", {"json": {"amount": 1}}), ("DELETE", f"{REC}/{uuid4()}", {})):  # fmt: skip
        r = pins.api.request(method, url, headers=auth(pin), **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (method, r.text)


def test_a_cost_cannot_start_in_a_closed_month(w: World) -> None:
    cur = months_from(today(w), 0)
    n = "select count(*) from public.recurring_expense where tenant_id = %s"
    r = make(w, starts_on=str(cur - dt.timedelta(days=1)))
    assert r.status_code == 422, r.text
    assert r.json()["error"]["details"][0]["field"] == "starts_on"
    assert "No se pueden cambiar meses cerrados" in r.text
    assert w.one(n, w.mine.tenant) == 0
    assert (
        make(w, starts_on=str(cur)).status_code == 201
    )  # the first day of the current month is open
