"""#1244: `PUT /v1/pos/menu-items/{id}/availability` against the database (contract v0.58.0).

A manager marks a dish sold out from a tablet with the PIN proof of this dish, this value and this
clock: `200`, the dish changes at the tablet's location, one audit row, and the clock decides two
changes in any order. A proof for another subject, dish or person, a person without `pos.void`, a
dish of another location and a token that is not a tablet's are refused; nothing changes then.
"""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pin_session_rig import Pins, pin_rig
from push_rig import Rig
from route_rig import auth, proof_key, seal_pins

from tamal_contracts import pin
from tamal_contracts.availability import ItemAvailability, proof_subject

pytestmark = pytest.mark.db

# What each rig dish showed before a test touched it: None when it had no row at the location.
ORIGINAL: dict[UUID, bool | None] = {}


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    where = (rig.item, rig.here)
    with psycopg.connect(db_url, autocommit=True) as admin:
        held = admin.execute(
            "select is_available, availability_changed_at from public.menu_item_location"
            " where menu_item_id = %s and location_id = %s",
            where,
        ).fetchone()
    # A seeded dish has a row (its station); only what a test changes is put back, never the row.
    ORIGINAL[rig.item] = None if held is None else held[0]
    with pin_rig(rig, db_url) as p:
        try:
            yield p
        finally:
            with psycopg.connect(db_url, autocommit=True) as admin:
                try:
                    admin.execute("set session_replication_role = replica")
                    if held is None:
                        admin.execute(
                            "delete from public.menu_item_location"
                            " where menu_item_id = %s and location_id = %s",
                            where,
                        )
                    else:
                        admin.execute(
                            "update public.menu_item_location set is_available = %s,"
                            " availability_changed_at = %s, sold_out_until = null,"
                            " sold_out_by = null"
                            " where menu_item_id = %s and location_id = %s",
                            (held[0], held[1], *where),
                        )
                    admin.execute(
                        "delete from public.audit_log where entity_id = %s"
                        " and action = 'menu_item.availability_set'",
                        (rig.item,),
                    )
                finally:
                    admin.execute("set session_replication_role = origin")


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def put(
    pins: Pins,
    available: bool,
    at: dt.datetime,
    *,
    who: UUID | None = None,
    subject: str | None = None,
    item: UUID | None = None,
    token: str | None = None,
) -> Any:
    person = who or pins.manager
    target = item or pins.rig.item
    key = proof_key(pins.rig, pins.tablet, person)
    message = pin.authorization_message(
        person, pins.tablet, subject or proof_subject(available), target, at
    )
    return pins.api.put(
        f"/v1/pos/menu-items/{target}/availability",
        json={
            "is_available": available,
            "changed_at": at.isoformat(),
            "authorized_by": str(person),
            "authorization_proof": pin.prove(key, message),
        },
        headers=auth(token or pins.token),
    )


def available(pins: Pins) -> bool | None:
    held: bool | None = pins.one(
        "select is_available from public.menu_item_location where menu_item_id = %s "
        "and location_id = %s",
        (pins.rig.item, pins.rig.here),
    )
    return held


def audits(pins: Pins) -> int:
    return int(
        pins.one(
            "select count(*) from public.audit_log where entity_id = %s "
            "and action = 'menu_item.availability_set'",
            (pins.rig.item,),
        )
    )


def test_a_manager_marks_a_dish_sold_out_and_back(pins: Pins) -> None:
    at = now() - dt.timedelta(minutes=3)
    out = put(pins, False, at)
    assert out.status_code == 200, out.text
    got = ItemAvailability.model_validate(out.json())
    assert (got.is_available, got.applied, got.changed_at) == (False, True, at)
    assert available(pins) is False and audits(pins) == 1
    back = put(pins, True, at + dt.timedelta(minutes=1))
    assert back.json()["applied"] is True
    assert available(pins) is True and audits(pins) == 2


def test_the_latest_clock_wins_in_any_order_of_arrival(pins: Pins) -> None:
    early, late = now() - dt.timedelta(minutes=9), now() - dt.timedelta(minutes=2)
    assert put(pins, True, late).json()["applied"] is True
    stale = put(pins, False, early)
    assert stale.status_code == 200
    got = ItemAvailability.model_validate(stale.json())
    assert (got.applied, got.is_available) == (False, True)
    assert available(pins) is True and audits(pins) == 0  # an un-86 of a dish never marked


def test_a_clock_far_ahead_is_refused_each_time_and_never_beats_a_later_mark(pins: Pins) -> None:
    far = now() + dt.timedelta(days=3)
    assert put(pins, False, far).status_code == 422
    assert put(pins, True, now() - dt.timedelta(minutes=1)).json()["applied"] is True
    assert put(pins, False, far).status_code == 422  # the same proof, sent again later
    assert available(pins) is True and audits(pins) == 0


def test_at_an_equal_clock_sold_out_wins_in_any_order(pins: Pins) -> None:
    at = now() - dt.timedelta(minutes=2)
    assert put(pins, True, at).json()["applied"] is True
    assert put(pins, False, at).json()["applied"] is True
    assert put(pins, True, at).json()["applied"] is False
    assert available(pins) is False


def test_a_proof_that_does_not_check_changes_nothing(pins: Pins) -> None:
    at = now()
    for refused in (
        put(pins, False, at, subject="void"),
        put(pins, True, at, subject="item_sold_out"),  # a mark's proof never puts it back
        put(pins, False, at, item=uuid4()),
    ):
        assert refused.status_code in (403, 404)
    assert available(pins) == ORIGINAL[pins.rig.item] and audits(pins) == 0


def test_a_person_without_pos_void_may_not(pins: Pins) -> None:
    waiter = pins.rig.person("waiter")
    seal_pins(pins.rig)
    answer = put(pins, False, now(), who=waiter)
    assert answer.status_code == 403
    assert available(pins) == ORIGINAL[pins.rig.item]


def test_a_stranger_token_is_not_a_tablet(pins: Pins) -> None:
    answer = put(pins, False, now(), token="tamal_dev_" + "x" * 43)
    assert answer.status_code == 401
    assert available(pins) == ORIGINAL[pins.rig.item]
