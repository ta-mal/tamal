"""#590: a PIN session's token where `userAuth` is asked (contract 03 sections 2 and 5.7).

`GET /v1/me` answers `session: "pin"`, the person (their staff id), the tablet and its location
alone, and the role's permissions less those that need an account; the database gets the same
(`app.has_permission`), so what needs an excluded permission is `403`. A PIN session reads: a
write is `403` before the database. Every call checks again: a token past its minutes or of a
session over 12 hours is `401 session_expired`, as is one whose person left; an un-paired tablet's
is `401 device_revoked`; an unknown one `401 unauthenticated`. Unknown PIN tokens from one
address are limited like unknown device tokens (#335): `429` with `Retry-After`, while a token
the server gave still works.
"""

import datetime as dt
import secrets
from collections.abc import Iterator

import pytest
from pin_session_rig import ME, Pins, error, pin_rig
from push_rig import Rig
from route_rig import auth

from mermia_api.v1 import pos_strangers
from tamal_contracts.identity import Me, SessionKind
from tamal_contracts.permissions import Role, pin_session_permissions

pytestmark = pytest.mark.db

MINUTE = dt.timedelta(minutes=1)


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def stranger() -> str:
    return "tamal_pin_" + secrets.token_urlsafe(32)


def test_me_says_pin_the_person_the_tablet_and_its_location_alone(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    answer = pins.api.get(ME, headers=auth(token))
    assert answer.status_code == 200, answer.text
    me = Me.model_validate(answer.json())
    assert me.session is SessionKind.pin
    assert (me.user.id, me.user.name, me.user.email) == (pins.manager, "Prueba", None)
    assert (me.staff_id, me.device_id, me.role) == (pins.manager, pins.tablet, Role.manager)
    assert me.tenant.id == pins.rig.tenant
    assert me.permissions == pin_session_permissions(Role.manager)
    assert not me.all_locations
    assert [loc.id for loc in me.locations] == [pins.rig.here]


def test_a_pin_session_reads_the_back_office(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    assert pins.api.get("/v1/orders", headers=auth(token)).status_code == 200


def test_what_needs_an_account_is_forbidden(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    assert error(pins.api.get("/v1/devices", headers=auth(token))) == (403, "forbidden")
    here = f"/v1/locations/{pins.rig.here}"
    assert error(pins.api.patch(here, json={}, headers=auth(token))) == (403, "forbidden")
    item = {"name": "Agua", "category_id": None, "price": "20"}
    created = pins.api.post(
        "/v1/menu/items", json=item, headers=auth(token, **{"Idempotency-Key": "k"})
    )
    assert error(created) == (403, "forbidden")


def test_a_token_ends_with_its_minutes_and_with_its_session(pins: Pins) -> None:
    fresh = pins.session()
    pins.store(fresh)
    assert pins.api.get(ME, headers=auth(pins.given(fresh, MINUTE))).status_code == 200
    ran_out = pins.given(fresh, -MINUTE / 2)
    assert error(pins.api.get(ME, headers=auth(ran_out))) == (401, "session_expired")
    old = pins.session(12 * 60 * MINUTE + MINUTE)
    pins.store(old)
    over = pins.given(old, 5 * MINUTE)
    assert error(pins.api.get(ME, headers=auth(over))) == (401, "session_expired")


def test_a_person_who_left_the_location_or_was_archived_loses_the_token(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    conn = pins.rig.conn
    conn.execute("delete from public.staff_location where staff_id = %s", (pins.manager,))
    conn.commit()
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "session_expired")
    conn.execute(
        "insert into public.staff_location (tenant_id, staff_id, location_id) values (%s, %s, %s)",
        (pins.rig.tenant, pins.manager, pins.rig.here),
    )
    conn.execute("update public.staff set is_active = false where id = %s", (pins.manager,))
    conn.commit()
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "session_expired")


def test_an_unpaired_tablets_token_is_revoked_and_unknown_ones_are_unauthenticated(
    pins: Pins,
) -> None:
    token = pins.staff_token(pins.session())
    pins.rig.conn.execute(
        "update public.pos_device set revoked_at = now() where id = %s", (pins.tablet,)
    )
    pins.rig.conn.commit()
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "device_revoked")
    for bad in (stranger(), "tamal_pin_short", "tamal_pin_" + "!" * 43):
        assert error(pins.api.get(ME, headers=auth(bad))) == (401, "unauthenticated")


def test_unknown_pin_tokens_from_one_address_wait_but_a_given_one_goes_through(
    pins: Pins,
) -> None:
    token = pins.staff_token(pins.session())
    for _ in range(pos_strangers.MOST):
        assert error(pins.api.get(ME, headers=auth(stranger()))) == (401, "unauthenticated")
    held = pins.api.get(ME, headers=auth(stranger()))
    assert error(held) == (429, "rate_limited")
    assert 1 <= int(held.headers["Retry-After"]) <= pos_strangers.WINDOW_S
    assert pins.api.get(ME, headers=auth(token)).status_code == 200
