"""#590: `POST /v1/pos/sessions` against the database (contract 03 section 5.7).

A tablet sends the PIN session it wrote when a person typed their PIN, with its device token, and
gets a token of minutes for the back office, with the role's permissions less those that need an
account. The proof is checked as the push checks it. A session's first token comes only within 5
minutes of the PIN; later ones until the session is 12 hours old. Another device's session, a
proof that does not check, a person who is not at the tablet's location: `401 unauthenticated`.
A tablet that asks too often gets `429` with `Retry-After`.
"""

import datetime as dt
from collections.abc import Iterator

import pytest
from pin_session_rig import Pins, error, now, pin_rig
from push_rig import Rig
from route_rig import auth, push_body, seal_pins

from mermia_api.v1 import pos_limits
from tamal_contracts.identity import StaffSession
from tamal_contracts.permissions import Permission, Role, pin_session_permissions

pytestmark = pytest.mark.db

MINUTE = dt.timedelta(minutes=1)


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def test_a_fresh_pin_session_gets_a_token_of_minutes_with_the_pin_permissions(pins: Pins) -> None:
    s = pins.session()
    answer = pins.start(s)
    assert answer.status_code == 201, answer.text
    got = StaffSession.model_validate(answer.json())
    assert (got.session_id, got.staff_id) == (s.id, pins.manager)
    assert got.permissions == pin_session_permissions(Role.manager)
    assert Permission.staff_manage not in got.permissions
    assert Permission.reports_read in got.permissions
    assert got.token.startswith("tamal_pin_") and len(got.token) == len("tamal_pin_") + 43
    # on the database's clock, which set the expiry: this Mac's runs milliseconds apart from it
    # (#1653, #1701)
    db_now = pins.one("select clock_timestamp()")
    assert 9 * MINUTE < got.expires_at - db_now <= 10 * MINUTE
    # stored as the push stores it, unflagged; the token only as its hash
    assert pins.one("select flags from public.pos_pin_session where id = %s", (s.id,)) == []
    stored = pins.one(
        "select count(*) from public.pos_session_token where pin_session_id = %s and token_hash"
        " = encode(sha256(convert_to(%s, 'utf8')), 'hex')",
        (s.id, got.token),
    )
    assert stored == 1
    audit = "select action from public.audit_log where entity_id = %s and entity_type = %s"
    assert pins.one(audit, (s.id, "pos_pin_session")) == "pos_pin_session.push_applied"


def test_a_push_of_the_same_session_afterwards_finds_it_unchanged(pins: Pins) -> None:
    s = pins.session()
    pins.staff_token(s)
    pushed = pins.api.post(
        "/v1/pos/sync/push",
        json=push_body(pins.tablet, pins.rig.here, sessions=[s], sent=now()),
        headers=auth(pins.token),
    )
    assert pushed.status_code == 200, pushed.text
    (result,) = pushed.json()["results"]
    assert (result["id"], result["outcome"], result["flags"]) == (str(s.id), "unchanged", [])


def test_a_session_the_push_stored_gets_a_first_token_while_fresh(pins: Pins) -> None:
    s = pins.session(2 * MINUTE)
    pins.store(s)
    assert pins.start(s).status_code == 201


def test_a_first_token_comes_only_within_five_minutes_of_the_pin(pins: Pins) -> None:
    assert error(pins.start(pins.session(6 * MINUTE))) == (401, "session_expired")
    assert error(pins.start(pins.session(-6 * MINUTE))) == (401, "session_expired")
    stored = pins.session(20 * MINUTE)
    pins.store(stored)
    assert error(pins.start(stored)) == (401, "session_expired")


def test_a_session_that_had_a_token_gets_another_until_it_is_twelve_hours_old(
    pins: Pins,
) -> None:
    later = pins.session(3 * 60 * MINUTE)
    pins.store(later)
    pins.had_token(later, expired_ago=2 * 60 * MINUTE)
    answer = pins.start(later)
    assert answer.status_code == 201, answer.text
    over = pins.session(12 * 60 * MINUTE + MINUTE)
    pins.store(over)
    pins.had_token(over, expired_ago=60 * MINUTE)
    assert error(pins.start(over)) == (401, "session_expired")


def test_near_its_end_a_token_lasts_no_longer_than_the_session(pins: Pins) -> None:
    s = pins.session(12 * 60 * MINUTE - 3 * MINUTE)
    pins.store(s)
    pins.had_token(s, expired_ago=MINUTE)
    got = StaffSession.model_validate(pins.start(s).json())
    assert got.expires_at - now() <= 3 * MINUTE


def test_what_no_pin_on_this_tablet_could_have_made_is_unauthenticated(pins: Pins) -> None:
    other = pins.rig.device()
    elsewhere = pins.rig.person("manager", linked=False)
    seal_pins(pins.rig)  # their PIN opens: only the location is missing
    unknown = pins.rig.person("waiter")  # sealed by no secret of this server: it does not open
    wrong = pins.session().model_copy(update={"proof": "A" * 43 + "="})
    tampered = pins.session().model_copy(update={"started_at": now() - MINUTE})
    for s in (
        wrong,
        tampered,
        pins.session(device=other),  # another device's session, sent with this tablet's token
        pins.session(who=elsewhere),  # a person of another location
        pins.session(who=unknown),  # a person whose pin key does not open here
    ):
        assert error(pins.start(s)) == (401, "unauthenticated"), s
    assert (
        pins.one(
            "select count(*) from public.pos_session_token where device_id = %s", (pins.tablet,)
        )
        == 0
    )


def test_an_archived_person_gets_no_token(pins: Pins) -> None:
    s = pins.session()
    pins.rig.conn.execute(
        "update public.staff set is_active = false where id = %s", (pins.manager,)
    )
    pins.rig.conn.commit()
    assert error(pins.start(s)) == (401, "unauthenticated")


def test_a_stored_session_that_differs_or_was_flagged_stands_behind_nothing(pins: Pins) -> None:
    flagged = pins.session()
    pins.store(flagged, flags=("identity_unverified",))
    assert error(pins.start(flagged)) == (401, "unauthenticated")
    first = pins.session()
    pins.store(first.model_copy(update={"started_at": first.started_at - MINUTE}))
    assert error(pins.start(first)) == (401, "unauthenticated")


def test_an_unpaired_tablet_gets_no_token(pins: Pins) -> None:
    s = pins.session()
    pins.rig.conn.execute(
        "update public.pos_device set revoked_at = now() where id = %s", (pins.tablet,)
    )
    pins.rig.conn.commit()
    assert error(pins.start(s)) == (401, "device_revoked")


def test_a_tablet_that_asks_too_often_waits(pins: Pins) -> None:
    other = pins.rig.device()
    refused = pins.session(device=other)  # cheap to refuse: still counted
    for _ in range(pos_limits.SESSIONS.most):
        assert pins.start(refused).status_code == 401
    answer = pins.start(pins.session())
    assert error(answer) == (429, "rate_limited")
    assert int(answer.headers["Retry-After"]) >= 1
