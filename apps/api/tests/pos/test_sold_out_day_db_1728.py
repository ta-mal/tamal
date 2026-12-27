"""#1728 (contract v0.168.0, proposed, recommended default "agotado-por-hoy") against the database.

A mark "Por hoy" (the default) ends at the start of the location's next business day, decided by
the server from the mark's own clock (`app.sold_out_ends_at`, the shared vectors
`packages/pos-core/tests/vectors/sold_out_day.json`); the sync document reads it on the server's
clock (`app.now` here) and carries who and when; "Hasta que lo quite" stays and a manager's proof
of it signs its own subject; the audit row says which way the mark came (#1671); a change of the
value from the back office keeps a mark until put back; marks of several devices at one instant
end the same in any order; the push reads when a mark ended. Every test puts the dish back (the
`pins` fixture of #1244's tests). The permission is still `pos.sold_out`.
"""

import datetime as dt
import itertools
import json
from pathlib import Path
from typing import Any

import psycopg
import pytest
from pin_session_rig import Pins
from route_rig import auth, proof_key, seal_pins, session
from test_item_availability_route_db import available, pins

from mermia_api.pos import documents
from tamal_contracts import pin
from tamal_contracts.availability import ItemAvailability, SoldOutUntil, proof_subject
from tamal_contracts.pos import PinSession
from tamal_pos_core.availability import sold_out_ends_at

pytestmark = pytest.mark.db
__all__ = ["pins"]  # the fixture, shared with #1244's tests

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[4] / "packages/pos-core/tests/vectors/sold_out_day.json").read_text()
)


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def place(pins: Pins) -> tuple[str, dt.time]:
    row = pins.one(
        "select jsonb_build_array(timezone, business_day_cutoff) from public.location"
        " where id = %s",
        (pins.rig.here,),
    )
    return str(row[0]), dt.time.fromisoformat(str(row[1]))


def cook(pins: Pins) -> PinSession:
    person = pins.rig.person("kitchen")
    seal_pins(pins.rig)
    return session(pins.rig, pins.tablet, person, now() - dt.timedelta(minutes=30))


def by_cook(pins: Pins, at: dt.datetime, s: PinSession, until: str | None = None) -> Any:
    body: dict[str, Any] = {
        "is_available": False,
        "changed_at": at.isoformat(),
        "pin_session": s.model_dump(mode="json", exclude={"flags"}),
    }
    if until is not None:
        body["until"] = until
    return pins.api.put(
        f"/v1/pos/menu-items/{pins.rig.item}/availability", json=body, headers=auth(pins.token)
    )


def by_manager(
    pins: Pins, at: dt.datetime, until: SoldOutUntil, signs: SoldOutUntil | None = None
) -> Any:
    key = proof_key(pins.rig, pins.tablet, pins.manager)
    subject = proof_subject(False, signs or until)
    message = pin.authorization_message(pins.manager, pins.tablet, subject, pins.rig.item, at)
    return pins.api.put(
        f"/v1/pos/menu-items/{pins.rig.item}/availability",
        json={
            "is_available": False,
            "changed_at": at.isoformat(),
            "until": until.value,
            "authorized_by": str(pins.manager),
            "authorization_proof": pin.prove(key, message),
        },
        headers=auth(pins.token),
    )


def last_audit(pins: Pins) -> dict[str, Any]:
    after: dict[str, Any] = pins.one(
        "select after from public.audit_log where entity_id = %s"
        " and action = 'menu_item.availability_set' order by id desc limit 1",  # uuid v7: by time
        (pins.rig.item,),
    )
    return after


def document_at(db_url: str, pins: Pins, clock: dt.datetime) -> Any:
    """The dish's sync document as a device at the rig's location reads it at `clock`."""
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute("select set_config('app.now', %s, false)", (clock.isoformat(),))
        (doc,) = documents.menu_items(admin, pins.rig.tenant, pins.rig.here, [pins.rig.item])
        return doc


@pytest.mark.parametrize("case", VECTORS["ends"], ids=lambda c: c["name"])
def test_the_database_ends_por_hoy_as_the_pure_rule_does(db_url: str, case: dict[str, Any]) -> None:
    with psycopg.connect(db_url, autocommit=True) as admin:
        row = admin.execute(
            "select app.sold_out_ends_at(%s, %s, %s)",
            (case["changed_at"], case["timezone"], case["cutoff"]),
        ).fetchone()
    assert row is not None and row[0] == dt.datetime.fromisoformat(case["ends_at"])


def test_por_hoy_is_the_default_ends_at_the_business_day_start_and_says_who(
    pins: Pins, db_url: str
) -> None:
    s = cook(pins)
    at = now() - dt.timedelta(minutes=2)
    out = by_cook(pins, at, s)
    assert out.status_code == 200, out.text
    got = ItemAvailability.model_validate(out.json())
    ends = sold_out_ends_at(at, *place(pins))
    assert got.is_available is False and got.sold_out is not None
    assert (got.sold_out.since, got.sold_out.ends_at, got.sold_out.by) == (at, ends, s.staff_id)
    # The audit row says which way it came (#1671), how long and until when.
    after = last_audit(pins)
    assert (after["via"], after["pin_session_id"], after["until"]) == (
        "pin_session",
        str(s.id),
        "day_end",
    )
    assert dt.datetime.fromisoformat(after["ends_at"]) == ends
    # The document: agotado a second before the end (past local midnight), for sale from it.
    before = document_at(db_url, pins, ends - dt.timedelta(seconds=1))
    assert before.is_available is False and before.sold_out == got.sold_out
    later = document_at(db_url, pins, ends)
    assert later.is_available is True and later.sold_out is None
    assert available(pins) is False  # nothing was rewritten at the boundary


def test_hasta_que_lo_quite_stays_and_its_proof_is_its_own(pins: Pins, db_url: str) -> None:
    at = now() - dt.timedelta(minutes=2)
    replayed = by_manager(pins, at, SoldOutUntil.removed, signs=SoldOutUntil.day_end)
    assert replayed.status_code == 403, replayed.text
    out = by_manager(pins, at, SoldOutUntil.removed)
    assert out.status_code == 200, out.text
    got = ItemAvailability.model_validate(out.json())
    assert got.sold_out is not None and got.sold_out.ends_at is None
    after = last_audit(pins)
    assert (after["via"], after["pin_session_id"], after["until"]) == (
        "manager_pin",
        None,
        "removed",
    )
    far = document_at(db_url, pins, now() + dt.timedelta(days=3))
    assert far.is_available is False and far.sold_out is not None
    assert far.sold_out.by == pins.manager


def test_a_late_por_hoy_of_an_earlier_day_is_stored_and_reads_for_sale(pins: Pins) -> None:
    """A tablet offline overnight: the server stores last night's mark and never refuses it, and
    its day is over, so the answer (as of the server's clock) says for sale."""
    out = by_manager(pins, now() - dt.timedelta(hours=25), SoldOutUntil.day_end)
    assert out.status_code == 200, out.text
    got = ItemAvailability.model_validate(out.json())
    assert (got.applied, got.is_available, got.sold_out) == (True, True, None)
    assert available(pins) is False  # stored as it was said


def test_the_back_office_keeps_a_mark_until_put_back(pins: Pins) -> None:
    at = now() - dt.timedelta(minutes=2)
    assert by_manager(pins, at, SoldOutUntil.day_end).status_code == 200
    where = (pins.rig.item, pins.rig.here)
    with psycopg.connect(pins.rig.db_url, autocommit=True) as admin:
        admin.execute(
            "update public.menu_item_location set is_available = true"
            " where menu_item_id = %s and location_id = %s",
            where,
        )
        admin.execute(
            "update public.menu_item_location set is_available = false"
            " where menu_item_id = %s and location_id = %s",
            where,
        )
        row = admin.execute(
            "select sold_out_until, sold_out_by from public.menu_item_location"
            " where menu_item_id = %s and location_id = %s",
            where,
        ).fetchone()
    assert row == (None, None)


def _back_office_sold_out(pins: Pins) -> tuple[Any, ...]:
    """The back office marks the dish agotado (its PATCH writes through app.menu_set_place)."""
    where = (pins.rig.item, pins.rig.here)
    with psycopg.connect(pins.rig.db_url, autocommit=True) as admin:
        admin.execute(
            "select app.menu_set_place(%s, %s, %s, '{\"is_available\": false}'::jsonb)",
            (pins.rig.tenant, pins.rig.item, pins.rig.here),
        )
        row = admin.execute(
            "select is_available, sold_out_until, sold_out_by, availability_changed_at"
            " from public.menu_item_location where menu_item_id = %s and location_id = %s",
            where,
        ).fetchone()
    assert row is not None
    return tuple(row)


def test_the_back_office_agotado_over_a_running_por_hoy_lasts_until_put_back(
    pins: Pins, db_url: str
) -> None:
    at = now() - dt.timedelta(minutes=2)
    assert by_manager(pins, at, SoldOutUntil.day_end).status_code == 200
    held, until, by, clock = _back_office_sold_out(pins)
    assert (held, until, by) == (False, None, None)
    assert clock > at
    far = document_at(db_url, pins, now() + dt.timedelta(days=3))
    assert far.is_available is False


def test_the_back_office_agotado_over_an_ended_por_hoy_marks_it_again(
    pins: Pins, db_url: str
) -> None:
    """Last night's "Por hoy" ended (the dish reads for sale, the stored value is still false):
    the back office's "agotado" must not be lost writing false over false."""
    assert by_manager(pins, now() - dt.timedelta(hours=25), SoldOutUntil.day_end).status_code == 200
    assert document_at(db_url, pins, now()).is_available is True
    held, until, by, _ = _back_office_sold_out(pins)
    assert (held, until, by) == (False, None, None)
    assert document_at(db_url, pins, now() + dt.timedelta(days=3)).is_available is False


def test_a_station_edit_leaves_an_ended_por_hoy_as_it_is(pins: Pins) -> None:
    """Only the station changes: the ended mark's stored value, clock and end stay, so a device's
    later mark of that dish is never beaten by a clock the back office did not mean to set."""
    assert by_manager(pins, now() - dt.timedelta(hours=25), SoldOutUntil.day_end).status_code == 200
    where = (pins.rig.item, pins.rig.here)
    with psycopg.connect(pins.rig.db_url, autocommit=True) as admin:

        def held() -> tuple[Any, ...]:
            row = admin.execute(
                "select station_id, is_available, availability_changed_at, sold_out_until"
                " from public.menu_item_location where menu_item_id = %s and location_id = %s",
                where,
            ).fetchone()
            assert row is not None
            return tuple(row)

        station, *mark = held()
        other = admin.execute(
            "select id from public.prep_station where tenant_id = %s and location_id = %s"
            " and id is distinct from %s limit 1",
            (pins.rig.tenant, pins.rig.here, station),
        ).fetchone()
        moved = None if other is None else str(other[0])
        try:
            admin.execute(
                "select app.menu_set_place(%s, %s, %s, jsonb_build_object('station_id', %s::text))",
                (pins.rig.tenant, pins.rig.item, pins.rig.here, moved),
            )
            after, *kept = held()
            assert after != station
            assert kept == mark
        finally:
            admin.execute(
                "select app.menu_set_place(%s, %s, %s, jsonb_build_object('station_id', %s::text))",
                (
                    pins.rig.tenant,
                    pins.rig.item,
                    pins.rig.here,
                    None if station is None else str(station),
                ),
            )


def test_a_new_por_hoy_after_the_last_one_ended_is_audited(pins: Pins) -> None:
    assert by_manager(pins, now() - dt.timedelta(hours=25), SoldOutUntil.day_end).status_code == 200
    first = last_audit(pins)
    assert (
        by_manager(pins, now() - dt.timedelta(minutes=1), SoldOutUntil.day_end).status_code == 200
    )
    second = last_audit(pins)
    assert second["ends_at"] != first["ends_at"]
    assert (second["via"], second["until"]) == ("manager_pin", "day_end")


def test_the_push_reads_when_a_por_hoy_mark_ends(pins: Pins, db_url: str) -> None:
    at = now() - dt.timedelta(minutes=2)
    assert by_manager(pins, at, SoldOutUntil.day_end).status_code == 200
    with psycopg.connect(db_url, autocommit=True) as admin:
        rows = admin.execute(
            "select kind, id, value from app.pos_push_context(%s, %s, %s, %s)"
            " where kind like 'sold_out%%'",
            (pins.tablet, [pins.rig.item], at, at),
        ).fetchall()
    found = {(kind, row_id): value for kind, row_id, value in rows}
    ends = sold_out_ends_at(at, *place(pins))
    assert dt.datetime.fromisoformat(found[("sold_out", pins.rig.item)]) == at
    assert dt.datetime.fromisoformat(found[("sold_out_until", pins.rig.item)]) == ends


def _reset(admin: psycopg.Connection[Any], pins: Pins) -> None:
    admin.execute("set session_replication_role = replica")
    try:
        admin.execute(
            "update public.menu_item_location set is_available = true,"
            " availability_changed_at = null, sold_out_until = null, sold_out_by = null"
            " where menu_item_id = %s and location_id = %s",
            (pins.rig.item, pins.rig.here),
        )
    finally:
        admin.execute("set session_replication_role = origin")


def test_marks_of_several_devices_at_one_instant_end_the_same_in_every_order(
    pins: Pins, db_url: str
) -> None:
    """The vectors' people "a" < "b" are the rig's manager and cook in the order of their ids;
    every instant is moved into the past (the database refuses a clock ahead of its own)."""
    kitchen = pins.rig.person("kitchen")
    low, high = sorted([pins.manager, kitchen], key=str)
    people = {
        "00000000-0000-0000-0000-00000000000a": low,
        "00000000-0000-0000-0000-00000000000b": high,
        "00000000-0000-0000-0000-00000000000c": pins.manager,
    }
    shift = dt.datetime(2026, 12, 26, 22, tzinfo=dt.UTC) - (now() - dt.timedelta(days=1))

    def mark(admin: psycopg.Connection[Any], m: dict[str, Any]) -> bool:
        row = admin.execute(
            "select applied from app.pos_set_item_availability(%s, %s, %s, %s, %s, %s)",
            (
                pins.tablet,
                pins.rig.item,
                m["available"],
                dt.datetime.fromisoformat(m["at"]) - shift,
                people[m["by"]],
                m["until"],
            ),
        ).fetchone()
        assert row is not None
        return bool(row[0])

    def held(admin: psycopg.Connection[Any]) -> tuple[Any, ...]:
        row = admin.execute(
            "select is_available, availability_changed_at, sold_out_until is null, sold_out_by"
            " from public.menu_item_location where menu_item_id = %s and location_id = %s",
            (pins.rig.item, pins.rig.here),
        ).fetchone()
        assert row is not None
        return tuple(row)

    def expected(m: dict[str, Any]) -> tuple[Any, ...]:
        at = dt.datetime.fromisoformat(m["at"]) - shift
        if m["available"]:
            return (True, at, True, None)
        return (False, at, m["until"] == "removed", people[m["by"]])

    with psycopg.connect(db_url, autocommit=True) as admin:
        for case in VECTORS["stands"]:
            _reset(admin, pins)
            mark(admin, case["held"])
            assert mark(admin, case["incoming"]) is case["stands"], case["name"]
        for case in VECTORS["orders"]:
            for order in itertools.permutations(case["marks"]):
                _reset(admin, pins)
                for m in order:
                    mark(admin, m)
                assert held(admin) == expected(case["ends"]), (case["name"], order)


def test_the_permission_is_still_pos_sold_out(db_url: str) -> None:
    with psycopg.connect(db_url, autocommit=True) as admin:
        roles = admin.execute(
            "select array_agg(r::text order by r::text)"
            " from unnest(enum_range(null::app.member_role)) r"
            " where 'pos.sold_out' = any (app.role_permissions(r::text))"
        ).fetchone()
    assert roles is not None and roles[0] == ["admin", "kitchen", "manager", "owner"]


def test_a_waiter_still_may_not_mark_por_hoy_in_their_session(pins: Pins) -> None:
    waiter = pins.rig.person("waiter")
    seal_pins(pins.rig)
    s = session(pins.rig, pins.tablet, waiter, now() - dt.timedelta(minutes=5))
    answer = by_cook(pins, now(), s, until="day_end")
    assert answer.status_code == 403, answer.text
