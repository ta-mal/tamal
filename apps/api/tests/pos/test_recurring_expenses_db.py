"""TM-194: fixed monthly costs over the API, against the database (the spreading itself is pgTAP,
`supabase/tests/99_recurring_expenses.test.sql`).

Everything runs in tenants of the tests' own (the fixtures of TM-193), never the seed's.

- A change of amount from a later day splits the cost in two rows; the month is the sum of both.
- Without `applies_from` the change starts today; at or before the start it is made in place.
- DELETE of a started cost ends it yesterday (past days stay); one not started is removed.
- A waiter, a manager and a PIN session get 403; another tenant 404; an old version 409; the
  Idempotency-Key replays.
"""

# ruff: noqa: E501, F811

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

import pytest
from pin_session_rig import Pins
from route_rig import auth
from test_expenses_route_db import World, pins, w  # noqa: F401  (fixtures)

pytestmark = pytest.mark.db

REC = "/v1/finance/recurring-expenses"


def make(w: World, **over: Any) -> Any:
    body = {"location_id": str(w.loc), "category_id": str(w.cat("Renta")), "name": "Renta",
            "amount": 3000000, "starts_on": "2026-12-01", **over}  # fmt: skip
    return w.api.post(REC, json=body, headers=w.as_(w.mine))


def month(w: World, first: str, last: str) -> int:
    got: int = w.one(
        "select coalesce(sum(amount), 0)::bigint from app.daily_fixed_cost(%s, %s, %s, %s)",
        w.mine.tenant, w.loc, first, last,
    )  # fmt: skip
    return got


def today(w: World) -> dt.date:
    got: dt.date = w.one("select app.menu_business_day(%s, %s)", w.mine.tenant, w.loc)
    return got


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
    # December 2026 at 30,000: 3,000,000 centavos, the live check of the ticket
    assert month(w, "2026-12-01", "2026-12-31") == 3000000


def test_a_change_on_the_15th_splits_the_month_in_two_and_the_total_is_the_sum_of_both(
    w: World,
) -> None:
    h = w.as_(w.mine)
    old = make(w, starts_on="2026-12-01").json()
    r = w.api.patch(
        f"{REC}/{old['id']}",
        json={"amount": 6200000, "applies_from": "2026-12-15", "version": 1}, headers=h,
    )  # fmt: skip
    assert r.status_code == 200, r.text
    new = r.json()
    assert new["id"] != old["id"]
    assert (new["amount"], new["starts_on"], new["ends_on"], new["name"], new["version"]) == (
        6200000, "2026-12-15", None, "Renta", 1
    )  # fmt: skip
    ended = w.api.get(f"{REC}/{old['id']}", headers=h).json()
    assert (ended["amount"], ended["ends_on"]) == (3000000, "2026-12-14")
    assert month(w, "2026-12-01", "2026-12-14") == 1354839  # 14/31 of 3,000,000, half up
    assert month(w, "2026-12-15", "2026-12-31") == 3400000  # 17/31 of 6,200,000
    assert month(w, "2026-12-01", "2026-12-31") == 1354839 + 3400000
    assert w.audits(UUID(old["id"])) == ["recurring_expense.created", "recurring_expense.updated"]
    assert w.audits(UUID(new["id"])) == ["recurring_expense.created"]
    # the old row is not the live one any more at the same version: it moved to 2
    assert ended["version"] == 2


def test_a_change_without_a_date_starts_today_and_one_before_the_start_is_in_place(
    w: World,
) -> None:
    h = w.as_(w.mine)
    day = today(w)
    started = make(w, starts_on=str(day - dt.timedelta(days=10))).json()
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
    # applies_from on the very start day is in place too
    r = w.api.patch(
        f"{REC}/{future['id']}", json={"amount": 4100000, "applies_from": future["starts_on"]}, headers=h
    )  # fmt: skip
    assert (r.json()["id"], r.json()["amount"]) == (future["id"], 4100000)


def test_name_category_and_end_are_edited_in_place_and_the_dates_are_checked(w: World) -> None:
    h = w.as_(w.mine)
    e = make(w).json()
    r = w.api.patch(
        f"{REC}/{e['id']}",
        json={"name": "Renta local", "category_id": str(w.cat("Luz")), "ends_on": "2026-12-20"},
        headers=h,
    )  # fmt: skip
    assert r.status_code == 200, r.text
    assert (r.json()["id"], r.json()["name"], r.json()["ends_on"], r.json()["version"]) == (
        e["id"], "Renta local", "2026-12-20", 2
    )  # fmt: skip
    assert month(w, "2026-12-01", "2026-12-31") == 3000000 * 20 // 31 + (
        1 if 3000000 * 20 % 31 * 2 >= 31 else 0
    )
    # ends_on before starts_on, and applies_from outside the row, are 422 and change nothing
    for body in ({"ends_on": "2026-11-30"}, {"amount": 1, "applies_from": "2026-11-30"},
                 {"amount": 1, "applies_from": "2026-12-21"}):  # fmt: skip
        r = w.api.patch(f"{REC}/{e['id']}", json=body, headers=h)
        assert r.status_code == 422, (body, r.text)
    assert make(w, ends_on="2026-11-30").status_code == 422
    assert make(w, amount=0).status_code == 422
    assert make(w, category_id=str(uuid4())).status_code == 422
    assert w.one("select amount from public.recurring_expense where id = %s", e["id"]) == 3000000
    # a name of the contract's length (120) is stored
    assert make(w, name="x" * 120).status_code == 201


def test_deleting_a_started_cost_ends_it_yesterday_and_keeps_the_past(w: World) -> None:
    h = w.as_(w.mine)
    day = today(w)
    started = make(w, starts_on=str(day - dt.timedelta(days=40))).json()
    # every past day but the last one stays as it was (the month that is cut puts its leftover
    # centavos on its last covered day: spec, "leftover on the last open day")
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
            "amount": 90000, "starts_on": "2026-12-01"}  # fmt: skip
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
