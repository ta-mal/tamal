"""#593: a person's PIN set again or cleared through the staff API ends their PIN session tokens
(`app.pin_change_ends_tokens`), and only theirs; a token asked for while the PIN is being changed
does not outlive the change (`POST /v1/pos/sessions` holds the person's row while it gives one)."""

import secrets
import threading
from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from pin_session_rig import ME, Pins, error, owner, pin_rig
from push_rig import Rig
from route_rig import SECRETS, auth, seal_pins

pytestmark = pytest.mark.db


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def test_a_pin_set_through_the_api_ends_that_persons_tokens_and_no_one_elses(pins: Pins) -> None:
    cashier = pins.rig.person("cashier")
    seal_pins(pins.rig)
    managers = pins.staff_token(pins.session())
    cashiers = pins.staff_token(pins.session(who=cashier))
    with owner(pins) as bearer:
        answer = pins.api.put(
            f"/v1/staff/{pins.manager}/pin", json={"pin": "482913"}, headers=bearer
        )
        assert answer.status_code == 204, answer.text
    assert error(pins.api.get(ME, headers=auth(managers))) == (401, "unauthenticated")
    assert pins.api.get(ME, headers=auth(cashiers)).status_code == 200


def test_a_pin_cleared_by_adding_a_location_ends_the_tokens(pins: Pins) -> None:
    """`PATCH /v1/staff/{id}` adding a location clears the PIN (#557): its tokens end too."""
    token = pins.staff_token(pins.session())
    places = [str(pins.rig.here), str(pins.rig.there)]
    with owner(pins) as bearer:
        answer = pins.api.patch(
            f"/v1/staff/{pins.manager}", json={"location_ids": places}, headers=bearer
        )
        assert answer.status_code == 200, answer.text
        assert answer.json()["has_pin"] is False
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "unauthenticated")


def test_a_token_asked_while_the_pin_changes_does_not_outlive_the_change(pins: Pins) -> None:
    """The PIN is changed in a transaction still open when the tablet asks. The tablet's request
    waits for it and then finds the session's proof no longer checks; it never gets a token that
    the change's trigger already missed."""
    session = pins.session()
    sealed = SECRETS.seal_pin_key(pins.rig.tenant, pins.manager, secrets.token_bytes(32))
    answers: list[Any] = []
    asked = threading.Thread(target=lambda: answers.append(pins.start(session)))
    waited = False
    with psycopg.connect(pins.rig.db_url, autocommit=False) as writer:
        writer.execute(
            "update public.staff set pin_salt = %s, pin_key_sealed = %s where id = %s",
            (secrets.token_bytes(16), sealed, pins.manager),
        )
        asked.start()
        with psycopg.connect(pins.rig.db_url, autocommit=True) as watch:
            # Until the request waits on the person's row (well within the route's 5 s statement
            # timeout), or answers without waiting.
            for _ in range(200):
                row = watch.execute(
                    """select count(*) from pg_stat_activity
                       where wait_event_type = 'Lock' and pid <> pg_backend_pid()
                         and query like '%%from public.staff%%for share%%'"""
                ).fetchone()
                waited = row is not None and row[0] > 0
                if waited or answers:
                    break
                threading.Event().wait(0.02)
        writer.commit()
    asked.join(timeout=30)
    assert waited, ("the request did not wait for the PIN change", answers)
    assert len(answers) == 1
    answer = answers[0]
    if answer.status_code == 201:  # it must not work after the change
        got = pins.api.get(ME, headers=auth(answer.json()["token"]))
        assert error(got) == (401, "unauthenticated"), got.text
    else:
        assert error(answer) == (401, "unauthenticated")
