"""#1927 (proposed, recommended default "tablets-al-dia"; waiter loop r77) against the database.

`GET /v1/locations/{id}/tablets` tells a manager closing the day how every tablet of the location
is: its name, whether the server heard from it lately (by the server's clock), when, and what its
latest pull said it had not sent. Only someone who may reopen is told, in a PIN session or an
account; a cashier, a waiter, a cook or support gets `403`, and a location not theirs `404`. An
un-paired tablet and another location's are left out. Never a token, an id or a secret."""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from pin_session_rig import Pins, account, error, pin_rig
from push_rig import Rig
from route_rig import auth, seal_pins

from tamal_contracts.tablets import TabletStatusList

pytestmark = pytest.mark.db


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def _path(location: UUID) -> str:
    return f"/v1/locations/{location}/tablets"


def _set(
    pins: Pins,
    device: UUID,
    name: str,
    *,
    seen_ago: str | None,
    unsent: int | None,
    reported_ago: str | None,
) -> None:
    """The device as the server keeps it: its name, when it last heard from it, and its latest
    outbox report (`interval` texts, before the database's own clock)."""
    pins.rig.conn.execute(
        """update public.pos_device set name = %(name)s,
             last_seen_at = now() - %(seen)s::interval,
             outbox_count = %(unsent)s,
             outbox_reported_at = now() - %(reported)s::interval
           where id = %(id)s""",
        {"id": device, "name": name, "seen": seen_ago, "unsent": unsent, "reported": reported_ago},
    )
    pins.rig.conn.commit()


def _rows(answer: object) -> dict[str, dict[str, object]]:
    assert getattr(answer, "status_code", None) == 200, getattr(answer, "text", answer)
    body = TabletStatusList.model_validate(answer.json())  # type: ignore[attr-defined]
    return {r.name: r.model_dump() for r in body.items}


def test_a_manager_sees_each_tablet_of_her_location_and_what_it_has_not_sent(pins: Pins) -> None:
    terraza, gone = pins.rig.device(), pins.rig.device()
    elsewhere = pins.rig.device(pins.rig.there)
    _set(pins, pins.tablet, "Caja", seen_ago="10 seconds", unsent=0, reported_ago="5 seconds")
    _set(pins, terraza, "Terraza", seen_ago="40 minutes", unsent=2, reported_ago="40 minutes")
    _set(pins, gone, "Vieja", seen_ago="1 day", unsent=1, reported_ago="1 day")
    _set(pins, elsewhere, "Otra sucursal", seen_ago="1 second", unsent=0, reported_ago="1 second")
    pins.rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (gone,))
    pins.rig.conn.commit()
    token = pins.staff_token(pins.session())
    rows = _rows(pins.api.get(_path(pins.rig.here), headers=auth(token)))
    # (the rig's own tablet of this location is listed too)
    assert {"Caja", "Terraza"} <= set(rows)
    assert "Vieja" not in rows and "Otra sucursal" not in rows
    assert rows["Caja"]["this_device"] and rows["Caja"]["connected"]
    assert rows["Caja"]["unsent"] == 0
    assert not rows["Terraza"]["this_device"] and not rows["Terraza"]["connected"]
    assert rows["Terraza"]["unsent"] == 2
    assert isinstance(rows["Terraza"]["last_seen_at"], dt.datetime)


def test_a_report_a_push_emptied_or_one_from_before_the_pairing_is_unknown(pins: Pins) -> None:
    pushing, again = pins.rig.device(), pins.rig.device()
    _set(pins, pins.tablet, "Caja", seen_ago="1 second", unsent=0, reported_ago="1 second")
    _set(pins, pushing, "Barra", seen_ago="1 second", unsent=3, reported_ago=None)
    _set(pins, again, "Repareada", seen_ago="1 second", unsent=4, reported_ago="1 hour")
    pins.rig.conn.execute(
        "update public.pos_device set paired_at = now() - interval '1 minute' where id = %s",
        (again,),
    )
    pins.rig.conn.commit()
    token = pins.staff_token(pins.session())
    rows = _rows(pins.api.get(_path(pins.rig.here), headers=auth(token)))
    assert rows["Barra"]["unsent"] is None
    assert rows["Repareada"]["unsent"] is None


def test_no_token_id_or_secret_is_in_the_answer(pins: Pins) -> None:
    _set(pins, pins.tablet, "Caja", seen_ago="1 second", unsent=0, reported_ago="1 second")
    token = pins.staff_token(pins.session())
    answer = pins.api.get(_path(pins.rig.here), headers=auth(token))
    assert answer.status_code == 200, answer.text
    assert set(answer.json()) == {"location_id", "server_time", "connected_within_seconds", "items"}
    assert {k for row in answer.json()["items"] for k in row} == {
        "name",
        "this_device",
        "connected",
        "last_seen_at",
        "unsent",
    }
    row = pins.rig.conn.execute(
        "select token_hash, folio_prefix, encode(verifier_key_salt, 'hex') from public.pos_device"
        " where id = %s",
        (pins.tablet,),
    ).fetchone()
    pins.rig.conn.commit()
    assert row is not None
    for secret in (*row, str(pins.tablet), pins.token, token):
        assert str(secret) not in answer.text


def test_a_cashier_a_waiter_or_a_cook_in_a_pin_session_is_refused(pins: Pins) -> None:
    _set(pins, pins.tablet, "Caja", seen_ago="1 second", unsent=0, reported_ago="1 second")
    for role in ("cashier", "waiter", "kitchen"):
        person = pins.rig.person(role)
        seal_pins(pins.rig)
        token = pins.staff_token(pins.session(who=person))
        answer = pins.api.get(_path(pins.rig.here), headers=auth(token))
        assert error(answer) == (403, "forbidden"), role
        assert "Caja" not in answer.text


def test_only_an_account_that_may_reopen_is_told(pins: Pins) -> None:
    for role in ("owner", "manager"):
        with account(pins, role) as bearer:
            rows = _rows(pins.api.get(_path(pins.rig.here), headers=bearer))
            assert not any(r["this_device"] for r in rows.values()), role
    for role in ("cashier", "support"):
        with account(pins, role) as bearer:
            answer = pins.api.get(_path(pins.rig.here), headers=bearer)
            assert error(answer) == (403, "forbidden"), role


def test_a_location_not_theirs_is_404_and_a_device_token_is_no_person(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    for elsewhere in (pins.rig.there, uuid4()):
        answer = pins.api.get(_path(elsewhere), headers=auth(token))
        assert error(answer) == (404, "not_found"), elsewhere
    answer = pins.api.get(_path(pins.rig.here), headers=auth(pins.token))
    assert answer.status_code == 401, answer.text
