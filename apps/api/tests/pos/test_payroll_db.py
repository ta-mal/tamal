"""TM-195: payroll as an amount per period over the API, against the database.

Everything runs in tenants of the tests' own (the fixtures of TM-193), with fixed dates (Monday 2026-12-07 to Sunday
2026-12-13 is the week of most tests), never depending on today: payroll is a record of what was paid, so a past period is allowed.

- A period's amount is spread over its open days (the helper of TM-194) and the days add up exactly; a closed weekday gets 0.
- Overlap (under the finance lock): the same area, or either with no area, is 409 with a Spanish sentence that names the other
  entry by its dates; different areas and touching periods are allowed; a PATCH re-checks it.
- A fortnight across a month boundary is split by `app.daily_payroll` when asked by month.
- A waiter, a manager, a cashier and kitchen get 403 and a PIN session too; another tenant 404; an old version 409; the
  Idempotency-Key replays; a location scope is respected.
"""

# ruff: noqa: E501

from typing import Any
from uuid import uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)
from pin_session_rig import Pins
from route_rig import auth

pytestmark = pytest.mark.db

PAY = "/v1/finance/payroll"


def make(w: World, **over: Any) -> Any:
    body = {"location_id": str(w.loc), "period_start": "2026-12-07", "period_end": "2026-12-13",
            "amount": 7000003, **over}  # fmt: skip
    return w.api.post(PAY, json=body, headers=w.as_(w.mine))


def daily(w: World, first: str, last: str) -> list[tuple[str, int]]:
    rows = w.admin.execute(
        "select day::text, amount from app.daily_payroll(%s, %s, %s, %s) order by day",
        (w.mine.tenant, w.loc, first, last),
    ).fetchall()
    return [(r[0], r[1]) for r in rows]


def count(w: World) -> int:
    got: int = w.one(
        "select count(*) from public.payroll_entry where tenant_id = %s", w.mine.tenant
    )
    return got


def test_a_weekly_payroll_shows_on_each_open_day_and_adds_up_exactly(w: World) -> None:
    r = make(w, note="Semana 50")
    assert r.status_code == 201, r.text
    assert r.json()["area"] is None and r.json()["note"] == "Semana 50" and r.json()["version"] == 1
    rows = daily(w, "2026-12-07", "2026-12-13")
    assert [d for d, _ in rows] == [f"2026-12-{n:02d}" for n in range(7, 14)]
    assert [a for _, a in rows] == [1000000] * 6 + [1000003]  # the leftover is on the last day
    assert sum(a for _, a in rows) == 7000003
    assert w.audits(r.json()["id"]) == ["payroll_entry.created"]


def test_a_closed_monday_gets_zero_and_the_total_is_exact(w: World) -> None:
    w.admin.execute("update public.location set closed_weekdays = '{1}' where id = %s", (w.loc,))
    assert make(w).status_code == 201
    rows = daily(w, "2026-12-07", "2026-12-13")
    assert "2026-12-07" not in [d for d, _ in rows]  # Monday: no row, that is 0
    assert [a for _, a in rows] == [1166667] * 5 + [1166668]
    assert sum(a for _, a in rows) == 7000003


def test_a_fortnight_across_a_month_boundary_is_split_when_asked_by_month(w: World) -> None:
    assert (
        make(w, period_start="2026-12-24", period_end="2027-01-06", amount=1400001).status_code
        == 201
    )
    dec, jan = daily(w, "2026-12-01", "2026-12-31"), daily(w, "2027-01-01", "2027-01-31")
    assert (len(dec), len(jan)) == (8, 6)
    assert (sum(a for _, a in dec), sum(a for _, a in jan)) == (800000, 600001)
    assert sum(a for _, a in dec + jan) == 1400001
    assert daily(w, "2026-12-01", "2026-12-23") == [] and daily(w, "2027-01-07", "2027-01-31") == []


def test_the_same_area_or_a_total_that_overlaps_is_409_and_names_the_other_entry(w: World) -> None:
    first = make(w, area="kitchen").json()
    for body in (
        {"area": "kitchen", "period_start": "2026-12-13", "period_end": "2026-12-20"},  # same area
        {
            "area": None,
            "period_start": "2026-12-01",
            "period_end": "2026-12-07",
        },  # a total over an area
    ):
        r = make(w, **body)
        assert (r.status_code, r.json()["error"]["code"]) == (409, "conflict"), r.text
        assert (
            "Ya hay una nómina del 7 al 13 de diciembre (cocina) que se encima con estas fechas."
            in r.text
        )
    assert count(w) == 1
    # and the other way round: an area over a total
    w.api.delete(f"{PAY}/{first['id']}", headers=w.as_(w.mine))
    make(w, area=None)
    r = make(w, area="floor", period_start="2026-12-10", period_end="2026-12-10")
    assert r.status_code == 409 and "del 7 al 13 de diciembre (total)" in r.text
    assert count(w) == 1


def test_different_areas_and_touching_periods_are_allowed(w: World) -> None:
    assert make(w, area="kitchen").status_code == 201
    assert make(w, area="floor").status_code == 201  # same week, another area
    assert (
        make(w, area="kitchen", period_start="2026-12-14", period_end="2026-12-20").status_code
        == 201
    )  # starts the day after
    assert (
        make(w, area="kitchen", period_start="2026-12-01", period_end="2026-12-06").status_code
        == 201
    )  # ends the day before
    assert make(w, area="bar", location_id=str(w.loc2)).status_code == 201  # another location
    assert make(w, area=None, location_id=str(w.loc2)).status_code == 409  # a total over that bar
    assert count(w) == 5


def test_a_patch_that_creates_an_overlap_is_409_and_one_that_does_not_clash_with_itself_is_fine(
    w: World,
) -> None:
    a = make(w, area="kitchen").json()
    b = make(w, area="kitchen", period_start="2026-12-14", period_end="2026-12-20").json()
    h = w.as_(w.mine)
    r = w.api.patch(
        f"{PAY}/{b['id']}", json={"period_start": "2026-12-13", "version": b["version"]}, headers=h
    )
    assert r.status_code == 409 and "del 7 al 13 de diciembre (cocina)" in r.text, r.text
    assert (
        w.one("select period_start::text from public.payroll_entry where id = %s", b["id"])
        == "2026-12-14"
    )
    r = w.api.patch(
        f"{PAY}/{b['id']}", json={"area": None, "version": b["version"]}, headers=h
    )  # a total next to a kitchen week
    assert r.status_code == 200 and r.json()["area"] is None
    r = w.api.patch(
        f"{PAY}/{a['id']}", json={"period_end": "2026-12-12", "version": a["version"]}, headers=h
    )  # itself is left out
    assert r.status_code == 200 and r.json()["version"] == 2


def test_a_patch_edits_in_place_and_a_delete_is_hard_and_both_are_audited(w: World) -> None:
    p = make(w).json()
    h = w.as_(w.mine)
    r = w.api.patch(
        f"{PAY}/{p['id']}",
        json={"amount": 5000000, "area": "admin", "note": "Ajuste", "version": 1},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert (r.json()["amount"], r.json()["area"], r.json()["note"], r.json()["version"]) == (
        5000000,
        "admin",
        "Ajuste",
        2,
    )
    assert sum(a for _, a in daily(w, "2026-12-07", "2026-12-13")) == 5000000
    r = w.api.patch(
        f"{PAY}/{p['id']}", json={"note": None, "area": None}, headers=h
    )  # both may be cleared
    assert r.status_code == 200 and (r.json()["note"], r.json()["area"]) == (None, None)
    assert w.api.delete(f"{PAY}/{p['id']}", headers=h).status_code == 204
    assert count(w) == 0 and daily(w, "2026-12-07", "2026-12-13") == []
    assert w.audits(p["id"]) == [
        "payroll_entry.created",
        "payroll_entry.updated",
        "payroll_entry.updated",
        "payroll_entry.deleted",
    ]
    assert w.api.get(f"{PAY}/{p['id']}", headers=h).status_code == 404


def test_the_period_is_checked_and_a_past_one_is_allowed(w: World) -> None:
    for body in (
        {"period_start": "2026-12-08", "period_end": "2026-12-07"},  # backwards
        {"period_start": "2026-12-01", "period_end": "2027-01-01"},  # 32 days
        {"area": "chef"},
    ):
        r = make(w, **body)
        assert r.status_code == 422, (body, r.text)
    assert count(w) == 0
    assert (
        make(w, period_start="2026-12-01", period_end="2026-12-31", amount=3100000).status_code
        == 201
    )  # 31 days is the limit
    assert (
        make(w, period_start="2020-01-06", period_end="2020-01-12").status_code == 201
    )  # long ago
    p = make(w, period_start="2020-02-03", period_end="2020-02-09").json()
    r = w.api.patch(
        f"{PAY}/{p['id']}", json={"period_end": "2020-03-20"}, headers=w.as_(w.mine)
    )  # a patch too
    assert r.status_code == 422


def test_an_old_version_is_409_and_the_key_replays_and_writes_once(w: World) -> None:
    p = make(w).json()
    r = w.api.patch(f"{PAY}/{p['id']}", json={"amount": 1, "version": 5}, headers=w.as_(w.mine))
    assert (r.status_code, r.json()["error"]["code"]) == (409, "version_conflict")
    h = {**w.as_(w.mine), "Idempotency-Key": "payroll-1"}
    body = {
        "location_id": str(w.loc),
        "period_start": "2026-11-02",
        "period_end": "2026-11-08",
        "amount": 100,
    }
    one, two = w.api.post(PAY, json=body, headers=h), w.api.post(PAY, json=body, headers=h)
    assert (one.status_code, two.status_code) == (201, 201) and one.json() == two.json()
    assert count(w) == 2


def test_another_tenant_sees_nothing_and_changes_nothing(w: World) -> None:
    p = make(w).json()
    theirs = w.as_(w.other)
    calls: list[tuple[str, dict[str, Any]]] = [
        ("GET", {}),
        ("PATCH", {"json": {"amount": 1}}),
        ("DELETE", {}),
    ]
    for method, kw in calls:
        r = w.api.request(method, f"{PAY}/{p['id']}", headers=theirs, **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), (method, r.text)
    assert p["id"] not in [x["id"] for x in w.api.get(PAY, headers=theirs).json()["items"]]
    assert w.api.post(PAY, headers=theirs, json={"location_id": str(w.loc), "period_start": "2026-12-07",
                                                 "period_end": "2026-12-13", "amount": 1}).status_code == 404  # fmt: skip
    assert w.one("select amount from public.payroll_entry where id = %s", p["id"]) == 7000003


def test_a_member_limited_to_one_location_reaches_only_its_payroll(w: World) -> None:
    sub = w.member("admin", locations=[w.loc])
    mine, elsewhere = make(w).json(), make(w, location_id=str(w.loc2)).json()
    h = w.as_(sub)
    assert [x["id"] for x in w.api.get(PAY, headers=h).json()["items"]] == [mine["id"]]
    assert w.api.get(f"{PAY}/{elsewhere['id']}", headers=h).status_code == 404
    assert w.api.delete(f"{PAY}/{elsewhere['id']}", headers=h).status_code == 404
    assert (
        make(
            w, location_id=str(w.loc2), period_start="2027-01-04", period_end="2027-01-10"
        ).status_code
        == 201
    )
    r = w.api.post(
        PAY,
        headers=h,
        json={
            "location_id": str(w.loc2),
            "period_start": "2027-02-01",
            "period_end": "2027-02-07",
            "amount": 1,
        },
    )
    assert r.status_code == 404


def _routes(w: World) -> list[tuple[str, str, dict[str, Any]]]:
    e = uuid4()
    new = {
        "location_id": str(w.loc),
        "period_start": "2026-12-07",
        "period_end": "2026-12-13",
        "amount": 1,
    }
    return [("GET", PAY, {}), ("POST", PAY, {"json": new}), ("GET", f"{PAY}/{e}", {}),
            ("PATCH", f"{PAY}/{e}", {"json": {"amount": 1}}), ("DELETE", f"{PAY}/{e}", {})]  # fmt: skip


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
    assert count(w) == 0


def test_a_pin_session_gets_403_on_every_route(pins: Pins) -> None:
    pin = pins.staff_token(pins.session())
    new = {
        "location_id": str(pins.rig.here),
        "period_start": "2026-12-07",
        "period_end": "2026-12-13",
        "amount": 1,
    }
    for method, url, kw in (("GET", PAY, {}), ("POST", PAY, {"json": new}), ("GET", f"{PAY}/{uuid4()}", {}),
                            ("PATCH", f"{PAY}/{uuid4()}", {"json": {"amount": 1}}), ("DELETE", f"{PAY}/{uuid4()}", {})):  # fmt: skip
        r = pins.api.request(method, url, headers=auth(pin), **kw)
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (method, r.text)
