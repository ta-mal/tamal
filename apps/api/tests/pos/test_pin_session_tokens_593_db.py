"""#593: the follow-ups of the PIN session token (#590, contract section 5.7).

- Setting a person's PIN again, or clearing it, deletes the tokens their PIN sessions got: the old
  PIN may have been seen, so they stop at once (`401 unauthenticated`), not after 10 minutes.
- The hourly job deletes the token rows that expired long ago (`pin_token_cleanup`), also of a
  tablet that stopped asking; rows of sessions not over yet stay.
- A token lookup the database does not answer within `pin_tokens.STATEMENT_TIMEOUT`, or whose
  connection is dropped while it waits, is `503` with `Retry-After`, never a `500`.
"""

import datetime as dt
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

import psycopg
import pytest
from pin_session_rig import ME, Pins, error, pin_rig
from push_rig import Rig
from route_rig import auth

from mermia_api import pin_token_cleanup
from mermia_api.v1 import pin_tokens

pytestmark = pytest.mark.db

MINUTE = dt.timedelta(minutes=1)


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


def _set(pins: Pins, sql: str) -> None:
    pins.rig.conn.execute(sql, (pins.manager,))
    pins.rig.conn.commit()


def test_setting_the_pin_again_ends_the_tokens_of_that_person(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    assert pins.api.get(ME, headers=auth(token)).status_code == 200
    _set(
        pins, "update public.staff set pin_salt = decode(md5(random()::text), 'hex') where id = %s"
    )
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "unauthenticated")


def test_clearing_the_pin_ends_the_tokens_of_that_person(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    _set(
        pins,
        """update public.staff set pin_salt = null, pin_key_sealed = null, pin_iterations = null,
             pin_digits = null where id = %s""",
    )
    assert error(pins.api.get(ME, headers=auth(token))) == (401, "unauthenticated")


def test_another_change_to_the_person_keeps_their_tokens(pins: Pins) -> None:
    """A new name is no reason to ask for the PIN again (the role and the place are checked on
    every call anyway)."""
    token = pins.staff_token(pins.session())
    _set(pins, "update public.staff set display_name = 'Otra' where id = %s")
    assert pins.api.get(ME, headers=auth(token)).status_code == 200


def test_the_hourly_cleanup_deletes_rows_long_expired_and_keeps_the_rest(pins: Pins) -> None:
    gone, kept = pins.session(), pins.session()
    pins.store(gone)
    pins.store(kept)
    long_ago = pin_token_cleanup.FORGET_AFTER + MINUTE
    pins.had_token(gone, long_ago)
    pins.had_token(kept, pin_token_cleanup.FORGET_AFTER - 5 * MINUTE)
    live = pins.given(kept, 5 * MINUTE)
    count = "select count(*) from public.pos_session_token where pin_session_id = %s"
    assert pins.one(count, (gone.id,)) == 1
    deleted = pin_token_cleanup.run_job(pins.rig.db_url)
    assert deleted >= 1
    assert pins.one(count, (gone.id,)) == 0
    assert pins.one(count, (kept.id,)) == 2
    assert pins.api.get(ME, headers=auth(live)).status_code == 200


@contextmanager
def locked(pins: Pins, table: str = "pos_session_token") -> Iterator[None]:
    """`table` locked by another transaction until the block ends: a reader of it waits."""
    with psycopg.connect(pins.rig.db_url, autocommit=False) as other:
        other.execute("set local lock_timeout = '5s'")
        other.execute(f"lock table public.{table} in access exclusive mode")
        try:
            yield
        finally:
            other.rollback()


def _dropped_while_waiting(pins: Pins, table: str, ask: Callable[[], Any]) -> Any:
    """`ask()`'s answer when the connection of the request is dropped (as a restart or a
    network cut does) while it waits on `table`."""
    answers: list[Any] = []

    def run() -> None:
        try:
            answers.append(ask())
        except Exception as e:  # the test client re-raises what the app did not handle (a 500)
            answers.append(e)

    call = threading.Thread(target=run)
    row = None
    try:
        with locked(pins, table), psycopg.connect(pins.rig.db_url, autocommit=True) as admin:
            call.start()
            for _ in range(500):
                row = admin.execute(
                    """select pg_terminate_backend(pid) from pg_stat_activity
                       where wait_event_type = 'Lock' and query like %s
                         and pid <> pg_backend_pid()""",
                    (f"%{table}%",),
                ).fetchone()
                if row is not None:
                    break
                threading.Event().wait(0.02)
    finally:
        call.join(timeout=60)
    assert row is not None, (f"the request never waited on {table}", answers)
    assert len(answers) == 1
    return answers[0]


def _token(pins: Pins) -> str:
    fresh = pins.session()
    pins.store(fresh)
    return pins.given(fresh, 5 * MINUTE)


def test_a_lookup_past_its_statement_timeout_is_503(pins: Pins) -> None:
    token = _token(pins)
    with locked(pins):
        answer = pins.api.get(ME, headers=auth(token))
    assert error(answer) == (503, "unavailable")
    assert answer.headers["Retry-After"] == str(pin_tokens.RETRY_AFTER)


def test_a_lookup_whose_connection_is_dropped_is_503(
    pins: Pins, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(pin_tokens, "STATEMENT_TIMEOUT", "30s")  # dropped before it runs out
    token = _token(pins)
    answer = _dropped_while_waiting(
        pins, "pos_session_token", lambda: pins.api.get(ME, headers=auth(token))
    )
    assert error(answer) == (503, "unavailable")


def test_a_pos_route_whose_connection_is_dropped_is_503(pins: Pins) -> None:
    """The same for the POS routes (`pos_device.pos_connection`): the tablet retries."""
    where = {"location_id": str(pins.rig.here)}
    answer = _dropped_while_waiting(
        pins,
        "pos_device",
        lambda: pins.api.get("/v1/pos/snapshot", params=where, headers=auth(pins.token)),
    )
    assert error(answer) == (503, "unavailable")
    assert answer.headers["Retry-After"] == str(pin_tokens.RETRY_AFTER)
