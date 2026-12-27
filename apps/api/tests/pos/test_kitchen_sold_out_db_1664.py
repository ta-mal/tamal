"""#1664 (contract v0.145.0, proposed, recommended default "cocina-agota") against the database.

The cook marks a dish agotado from Cocina, and back, with their own PIN session and no manager's
PIN: `200`, the dish changes at the tablet's location and the audit row names the cook, the tablet
and the mark's clock. A person without `pos.sold_out` (a waiter, a cashier), another tablet's
session, a forged proof, a session stored flagged, or one out of its window by the server's clock
are refused and nothing changes. The database's clock rule runs the contract's vectors
(`packages/api-contracts/vectors/item_availability.json`), the same ones as `tamal_pos_core`, in
every order of arrival. Every test puts the dish back (the `pins` fixture of #1244's tests).
"""

import datetime as dt
import itertools
import json
from pathlib import Path
from typing import Any

import psycopg
import pytest
from pin_session_rig import Pins
from route_rig import auth, seal_pins, session
from test_item_availability_route_db import ORIGINAL, audits, available, pins

from tamal_contracts.availability import ItemAvailability
from tamal_contracts.pos import PinSession

pytestmark = pytest.mark.db
__all__ = ["pins"]  # the fixture, shared with #1244's tests

VECTORS: dict[str, Any] = json.loads(
    (
        Path(__file__).parents[4] / "packages/api-contracts/vectors/item_availability.json"
    ).read_text()
)


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def cook_session(
    pins: Pins, role: str = "kitchen", ago: dt.timedelta = dt.timedelta(minutes=30)
) -> PinSession:
    person = pins.rig.person(role)
    seal_pins(pins.rig)
    return session(pins.rig, pins.tablet, person, now() - ago)


def put(pins: Pins, available_: bool, at: dt.datetime, s: PinSession) -> Any:
    return pins.api.put(
        f"/v1/pos/menu-items/{pins.rig.item}/availability",
        json={
            "is_available": available_,
            "changed_at": at.isoformat(),
            "pin_session": s.model_dump(mode="json", exclude={"flags"}),
        },
        headers=auth(pins.token),
    )


def test_the_cook_marks_a_dish_agotado_and_back_and_the_audit_says_who_and_when(pins: Pins) -> None:
    s = cook_session(pins)
    at = now() - dt.timedelta(minutes=2)
    out = put(pins, False, at, s)
    assert out.status_code == 200, out.text
    got = ItemAvailability.model_validate(out.json())
    assert (got.is_available, got.applied, got.changed_at) == (False, True, at)
    assert available(pins) is False and audits(pins) == 1
    after = pins.one(
        "select after from public.audit_log where entity_id = %s"
        " and action = 'menu_item.availability_set'",
        (pins.rig.item,),
    )
    assert after["authorized_by"] == str(s.staff_id)
    assert after["device_id"] == str(pins.tablet) and after["is_available"] is False
    assert dt.datetime.fromisoformat(after["changed_at"]) == at
    back = put(pins, True, at + dt.timedelta(minutes=1), s)
    assert back.status_code == 200, back.text
    assert back.json()["applied"] is True
    assert available(pins) is True and audits(pins) == 2


@pytest.mark.parametrize("role", ["waiter", "cashier"])
def test_a_person_without_pos_sold_out_may_not_in_their_own_session(pins: Pins, role: str) -> None:
    answer = put(pins, False, now(), cook_session(pins, role))
    assert answer.status_code == 403, answer.text
    assert available(pins) == ORIGINAL[pins.rig.item] and audits(pins) == 0


def test_another_tablets_session_a_forged_proof_or_one_out_of_its_window_is_refused(
    pins: Pins,
) -> None:
    cook = pins.rig.person("kitchen")
    seal_pins(pins.rig)
    other_tablet = pins.rig.device()
    fresh = now() - dt.timedelta(minutes=5)
    good = session(pins.rig, pins.tablet, cook, fresh)
    old = session(pins.rig, pins.tablet, cook, now() - dt.timedelta(hours=13))
    for s, at in (
        (session(pins.rig, other_tablet, cook, fresh), now()),  # made on another tablet
        (good.model_copy(update={"proof": "A" * 43 + "="}), now()),  # forged
        (good.model_copy(update={"staff_id": pins.manager}), now()),  # someone else's name on it
        (old, now()),  # its 12 hours are over
        (old, now() - dt.timedelta(hours=12, minutes=30)),  # dated inside them, arrives after
        (good, fresh - dt.timedelta(seconds=1)),  # dated before the PIN
    ):
        answer = put(pins, False, at, s)
        assert answer.status_code == 403, answer.text
    assert available(pins) == ORIGINAL[pins.rig.item] and audits(pins) == 0


def test_a_session_the_server_holds_flagged_or_different_stands_behind_nothing(pins: Pins) -> None:
    flagged = cook_session(pins)
    pins.store(flagged, flags=("identity_unverified",))
    assert put(pins, False, now(), flagged).status_code == 403
    # The same id stored with other contents (another start): the one sent is not the one held.
    other = cook_session(pins)
    pins.store(other.model_copy(update={"started_at": other.started_at - dt.timedelta(minutes=1)}))
    assert put(pins, False, now(), other).status_code == 403
    assert available(pins) == ORIGINAL[pins.rig.item] and audits(pins) == 0


def test_a_session_the_push_already_stored_as_it_is_stands_behind_the_mark(pins: Pins) -> None:
    # The usual case on a tablet that has synced since the PIN: the server holds the same session.
    s = cook_session(pins)
    pins.store(s)
    answer = put(pins, False, now() - dt.timedelta(minutes=1), s)
    assert answer.status_code == 200, answer.text
    assert available(pins) is False and audits(pins) == 1


@pytest.mark.parametrize(
    "change",
    [
        "update public.staff set pos_role = 'waiter' where id = %s",
        "update public.staff set is_active = false where id = %s",
        "delete from public.staff_location where staff_id = %s",
    ],
    ids=["now a waiter", "deactivated", "moved off the location"],
)
def test_a_cook_who_lost_the_right_after_the_pin_may_not_mark(pins: Pins, change: str) -> None:
    # Made a waiter: the proof still checks and the database refuses (it reads the role as it is
    # now). Deactivated or moved off: the tablet's location holds no key for them any more, so
    # the proof is refused first; the database's own check is the test below.
    s = cook_session(pins)
    pins.rig.conn.execute(change, (s.staff_id,))
    pins.rig.conn.commit()
    answer = put(pins, False, now() - dt.timedelta(minutes=1), s)
    assert answer.status_code == 403, answer.text
    assert available(pins) == ORIGINAL[pins.rig.item] and audits(pins) == 0


@pytest.mark.parametrize(
    "change",
    [
        "update public.staff set is_active = false where id = %s",
        "delete from public.staff_location where staff_id = %s",
    ],
    ids=["deactivated", "moved off the location"],
)
def test_the_database_refuses_a_cook_deactivated_or_moved_off(
    pins: Pins, db_url: str, change: str
) -> None:
    cook = pins.rig.person("kitchen")
    pins.rig.conn.execute(change, (cook,))
    pins.rig.conn.commit()
    with (
        psycopg.connect(db_url, autocommit=True) as admin,
        pytest.raises(psycopg.errors.InsufficientPrivilege),
    ):
        admin.execute(
            "select * from app.pos_set_item_availability(%s, %s, false, %s, %s)",
            (pins.tablet, pins.rig.item, now() - dt.timedelta(minutes=1), cook),
        )
    assert available(pins) == ORIGINAL[pins.rig.item] and audits(pins) == 0


# The database's clock rule, run over the contract's vectors -----------------------------------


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


def _set(
    admin: psycopg.Connection[Any], pins: Pins, mark: dict[str, Any], shift: dt.timedelta
) -> tuple[bool, bool]:
    row = admin.execute(
        "select is_available, applied from app.pos_set_item_availability(%s, %s, %s, %s, %s)",
        (
            pins.tablet,
            pins.rig.item,
            mark["available"],
            dt.datetime.fromisoformat(mark["at"]) - shift,
            pins.manager,
        ),
    ).fetchone()
    assert row is not None
    return bool(row[0]), bool(row[1])


def test_the_database_settles_marks_as_the_pure_rule_does_in_every_order(
    pins: Pins, db_url: str
) -> None:
    # Every vector instant is moved into the past: the database refuses a clock ahead of its own.
    shift = dt.datetime(2026, 12, 26, 15, tzinfo=dt.UTC) - (now() - dt.timedelta(days=1))
    with psycopg.connect(db_url, autocommit=True) as admin:
        for case in VECTORS["stands"]:
            _reset(admin, pins)
            if case["held"] is not None:
                _set(admin, pins, case["held"], shift)
            assert _set(admin, pins, case["incoming"], shift)[1] is case["stands"], case["name"]
        for case in VECTORS["orders"]:
            for order in itertools.permutations(case["marks"]):
                _reset(admin, pins)
                for mark in order:
                    _set(admin, pins, mark, shift)
                held = admin.execute(
                    "select is_available, availability_changed_at from public.menu_item_location"
                    " where menu_item_id = %s and location_id = %s",
                    (pins.rig.item, pins.rig.here),
                ).fetchone()
                assert held is not None
                ends = case["ends"]
                expected = (ends["available"], dt.datetime.fromisoformat(ends["at"]) - shift)
                assert (held[0], held[1]) == expected, (case["name"], order)
