"""#1736 (proposed, recommended default "caja-con-fondo"; waiter loop r33) against the database.

`GET /v1/locations/{id}/staff-today` tells a manager who works today ("Hoy trabajan: Ana, Beto,
Chuy" on Caja): who typed their PIN on a tablet of the location during its business day, first in
first, each once. The server decides who is told: someone who may reopen, in a PIN session or an
account; a cashier, a waiter or support gets `403`, and a location not theirs `404`. A session the
server flagged `identity_unverified`, or one of another business day, is nobody working."""

import datetime as dt
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import psycopg
import pytest
from pin_session_rig import Pins, account, error, pin_rig
from push_rig import Rig
from route_rig import auth, seal_pins, session
from v1_rig import token as v1_token

from mermia_api.v1 import staff_today as route
from tamal_contracts.identity import StaffTodayList
from tamal_pos_core.context import business_date

pytestmark = pytest.mark.db


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def _path(location: UUID) -> str:
    return f"/v1/locations/{location}/staff-today"


def _noon(pins: Pins) -> dt.datetime:
    """Six hours into the location's business day of the real today: the clock the route reads
    here, so no session the test stores falls on either side of a cutoff by chance."""
    row = pins.rig.conn.execute(
        "select timezone, business_day_cutoff from public.location where id = %s",
        (pins.rig.here,),
    ).fetchone()
    pins.rig.conn.commit()
    assert row is not None
    zone, cutoff = str(row[0]), row[1]
    assert isinstance(cutoff, dt.time)
    day = business_date(dt.datetime.now(dt.UTC), zone, cutoff)
    start = dt.datetime.combine(day, cutoff, ZoneInfo(zone)).astimezone(dt.UTC)
    return start + dt.timedelta(hours=6)


def _store(pins: Pins, who: UUID, at: dt.datetime, flags: tuple[str, ...] = ()) -> None:
    """A session `who` typed on the rig tablet at `at`, as a push stored it."""
    pins.store(session(pins.rig, pins.tablet, who, at), flags)


def _ids(answer: Any) -> list[UUID]:
    assert answer.status_code == 200, answer.text
    return [row.staff_id for row in StaffTodayList.model_validate(answer.json()).items]


def test_a_manager_in_a_pin_session_is_told_who_typed_a_pin_today(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    noon = _noon(pins)
    monkeypatch.setattr(route, "_now", lambda: noon)
    cashier, waiter, cook, stranger = (
        pins.rig.person(r) for r in ("cashier", "waiter", "kitchen", "waiter")
    )
    seal_pins(pins.rig)
    _store(pins, waiter, noon - dt.timedelta(hours=2))
    _store(pins, cashier, noon - dt.timedelta(hours=5))  # first in, at the day's opening
    _store(pins, cashier, noon - dt.timedelta(hours=1))  # again later: still once
    _store(pins, cook, noon - dt.timedelta(days=1))  # yesterday
    _store(pins, stranger, noon - dt.timedelta(hours=3), ("identity_unverified",))
    token = pins.staff_token(pins.session())  # the manager, at the real clock
    answer = pins.api.get(_path(pins.rig.here), headers=auth(token))
    ids = _ids(answer)
    assert [i for i in ids if i in {cashier, waiter, cook, stranger}] == [cashier, waiter]
    body = StaffTodayList.model_validate(answer.json())
    assert body.location_id == pins.rig.here
    first = next(row for row in body.items if row.staff_id == cashier)
    assert (first.role.value, first.since) == ("cashier", noon - dt.timedelta(hours=5))
    assert {k for row in answer.json()["items"] for k in row} == {
        "staff_id",
        "display_name",
        "role",
        "since",
    }


def test_a_pin_typed_just_before_the_cutoff_belongs_to_yesterday_and_hides_no_later_one(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The read takes hours either side of the day (a DST fold or gap), so yesterday's last PINs
    reach the rule: it drops them and still keeps the person's first PIN of today."""
    noon = _noon(pins)
    monkeypatch.setattr(route, "_now", lambda: noon)
    late, gone = pins.rig.person("waiter"), pins.rig.person("cashier")
    seal_pins(pins.rig)
    before_cutoff = noon - dt.timedelta(hours=6, minutes=30)  # 30 minutes before the day opens
    _store(pins, late, before_cutoff)
    _store(pins, late, noon - dt.timedelta(hours=1))
    _store(pins, gone, before_cutoff)
    token = pins.staff_token(pins.session())
    answer = pins.api.get(_path(pins.rig.here), headers=auth(token))
    assert gone not in _ids(answer)
    row = next(r for r in StaffTodayList.model_validate(answer.json()).items if r.staff_id == late)
    assert row.since == noon - dt.timedelta(hours=1)


def test_a_cashier_or_a_waiter_in_a_pin_session_is_refused(pins: Pins) -> None:
    for role in ("cashier", "waiter", "kitchen"):
        person = pins.rig.person(role)
        seal_pins(pins.rig)
        token = pins.staff_token(pins.session(who=person))
        answer = pins.api.get(_path(pins.rig.here), headers=auth(token))
        assert error(answer) == (403, "forbidden"), role
        assert "display_name" not in answer.text


def test_only_an_account_that_may_reopen_is_told(pins: Pins) -> None:
    for role in ("owner", "manager"):
        with account(pins, role) as bearer:
            assert pins.api.get(_path(pins.rig.here), headers=bearer).status_code == 200, role
    for role in ("cashier", "support"):
        with account(pins, role) as bearer:
            answer = pins.api.get(_path(pins.rig.here), headers=bearer)
            assert error(answer) == (403, "forbidden"), role


def test_the_tenants_other_location_lends_nobody_to_this_ones_list(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    noon = _noon(pins)
    monkeypatch.setattr(route, "_now", lambda: noon)
    here, there = pins.rig.person("waiter"), pins.rig.person("cashier")
    elsewhere = pins.rig.device(pins.rig.there)
    _store(pins, here, noon - dt.timedelta(hours=1))
    pins.rig.conn.execute(
        """insert into public.pos_pin_session
             (id, tenant_id, location_id, staff_id, device_id, started_at, proof)
           values (%s, %s, %s, %s, %s, %s, %s)""",
        (uuid4(), pins.rig.tenant, pins.rig.there, there, elsewhere, noon, "A" * 43 + "="),
    )
    pins.rig.conn.commit()
    with account(pins, "owner") as bearer:  # every location: still one list a location
        ids = _ids(pins.api.get(_path(pins.rig.here), headers=bearer))
        assert here in ids and there not in ids
        assert there in _ids(pins.api.get(_path(pins.rig.there), headers=bearer))


@contextmanager
def _manager_of_here(pins: Pins) -> Iterator[dict[str, str]]:
    """A manager whose own account has only the rig's location (not every one)."""
    user, sub = uuid4(), uuid4()
    conn = pins.rig.conn
    conn.execute(
        "insert into public.app_user (id, name, auth_user_id) values (%s, 'Gerente', %s)",
        (user, sub),
    )
    conn.execute(
        """insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)
           values (%s, %s, 'manager', %s, false)""",
        (pins.rig.tenant, user, [pins.rig.here]),
    )
    conn.commit()
    try:
        yield {"Authorization": f"Bearer {v1_token(sub)}"}
    finally:
        with psycopg.connect(pins.rig.db_url, autocommit=True) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.audit_log where actor_user_id = %s", (user,))
            admin.execute("delete from public.membership where user_id = %s", (user,))
            admin.execute("delete from public.app_user where id = %s", (user,))


def test_a_manager_account_of_one_location_gets_404_for_another(pins: Pins) -> None:
    with _manager_of_here(pins) as bearer:
        assert pins.api.get(_path(pins.rig.here), headers=bearer).status_code == 200
        answer = pins.api.get(_path(pins.rig.there), headers=bearer)
        assert error(answer) == (404, "not_found")


def test_a_location_not_theirs_is_404_and_a_device_token_is_no_person(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    for elsewhere in (pins.rig.there, uuid4()):
        answer = pins.api.get(_path(elsewhere), headers=auth(token))
        assert error(answer) == (404, "not_found"), elsewhere
    answer = pins.api.get(_path(pins.rig.here), headers=auth(pins.token))
    assert answer.status_code == 401, answer.text
