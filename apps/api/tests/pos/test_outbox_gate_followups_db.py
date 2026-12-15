"""#911: the freshness gate's follow-ups (contract section 9). None may make the gate say "fresh"
where it said "not fresh" before; each is a hole where a report written for the wrong pairing, or
a clearing that never happened, left a device looking idle while it was not.
"""

import time
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from push_rig import Rig
from wire_rig import Wire
from route_rig import Clock, auth, client, give_token
from test_outbox_push_in_flight_db import _cursor, _fresh, _pull, _reported_at_is_null

from mermia_api.pos import push_store
from mermia_api.v1 import pos_device
from mermia_api.v1.pos_device import PosDevice, new_device_token, token_hash

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
_PUSH_KEY = "select pg_try_advisory_xact_lock(hashtextextended('tamal/push-device/' || %s, 0))"


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def api(db_url: str, clock: Clock) -> Iterator[TestClient]:
    with client(db_url, clock) as c:
        yield c


def _re_pair(db_url: str, device: UUID) -> str:
    """The device is un-paired and paired again (`app.pair_device`): a new token, `paired_at` now.
    Returns the new token."""
    token = new_device_token()
    with psycopg.connect(db_url) as c:
        c.execute(
            "update public.pos_device set token_hash = %s, paired_at = now(), revoked_at = null "
            "where id = %s",
            (token_hash(token), device),
        )
    return token


def _version(db_url: str, device: UUID) -> int:
    with psycopg.connect(db_url) as c:
        row = c.execute("select version from public.pos_device where id = %s", (device,)).fetchone()
    assert row is not None
    return int(row[0])


def test_a_pull_looked_up_before_a_re_pair_writes_nothing_after_it(
    rig: Rig, api: TestClient, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Item 1: the old pairing's pull found its device, then the device was paired again; its
    report ("nothing waits") must not stand for the new pairing."""
    device = rig.device()
    token = give_token(rig, device)
    cursor = _cursor(api, token, rig.here)
    assert _pull(api, token, rig.here, cursor, count="2") == 200
    real = pos_device.find_device

    def looked_up_then_paired_again(conn: Conn, tok: str) -> PosDevice:
        found = real(conn, tok)
        _re_pair(db_url, device)  # in the window between the lookup and the report
        return found

    monkeypatch.setattr(pos_device, "find_device", looked_up_then_paired_again)
    assert _pull(api, token, rig.here, cursor, count="0") == 200
    assert not _fresh(db_url, device)
    with psycopg.connect(db_url) as c:
        row = c.execute(
            "select outbox_count from public.pos_device where id = %s", (device,)
        ).fetchone()
    assert row == (2,)  # the old pairing's report did not replace what was there


def test_the_first_pull_after_a_re_pair_writes_even_when_nothing_changed(
    rig: Rig, api: TestClient, db_url: str
) -> None:
    """Item 2: an unchanged report under 20 s old is not written again, but one from before the
    pairing is no report of the new pairing: without the write the device stays not fresh."""
    device = rig.device()
    token = give_token(rig, device)
    cursor = _cursor(api, token, rig.here)
    assert _pull(api, token, rig.here, cursor) == 200
    assert _fresh(db_url, device)
    new_token = _re_pair(db_url, device)
    assert not _fresh(db_url, device)  # reported before the pairing
    assert _pull(api, new_token, rig.here, cursor) == 200
    assert _fresh(db_url, device)
    assert auth(token)  # (the old token is gone: only the new one pulled)


def test_a_push_beside_another_pushs_early_write_still_empties_the_report(
    rig: Rig, db_url: str
) -> None:
    """Item 3: another push of the device holds the push key while it empties the report (its
    transaction is open); this push must clear the report too, not return and leave it."""
    device = rig.device()
    with psycopg.connect(db_url) as c:
        c.execute(
            "update public.pos_device set outbox_reported_at = now() where id = %s", (device,)
        )
    with psycopg.connect(db_url) as other, psycopg.connect(db_url) as mine:
        taken = other.execute(_PUSH_KEY, (str(device),)).fetchone()
        assert taken == (True,)  # the other push's early write is under way
        started = time.monotonic()
        push_store.forget_outbox_report(mine, device, rig.token_hashes[device])
        assert time.monotonic() - started < 0.9  # it never waited for the other
        other.rollback()
    assert _reported_at_is_null(db_url, device)


def test_a_push_beside_a_running_push_neither_waits_nor_fails(rig: Rig, db_url: str) -> None:
    """The other push is running: it holds the push key and the row, and emptied the report when
    it began. This one is refused later by `begin`; here it must not wait for the row (a wait
    would be a 503 instead of the immediate refusal, TM-327)."""
    device = rig.device()
    with psycopg.connect(db_url) as running, psycopg.connect(db_url) as mine:
        running.execute("set local role service_role")
        push_store.begin(running, device, rig.token_hashes[device])
        started = time.monotonic()
        push_store.forget_outbox_report(mine, device, rig.token_hashes[device])
        assert time.monotonic() - started < 0.9
        running.rollback()


def test_a_push_does_not_touch_a_report_that_is_already_empty(rig: Rig, db_url: str) -> None:
    """Item 4: an update that sets null on null still bumps the row's version; a device that sent
    a push with nothing reported must not move."""
    device = rig.device()
    assert _reported_at_is_null(db_url, device)
    before = _version(db_url, device)
    rig.push(device)
    assert _version(db_url, device) == before


def test_a_push_empties_a_report_with_one_change_of_the_row(rig: Rig, db_url: str) -> None:
    device = rig.device()
    with psycopg.connect(db_url) as c:
        c.execute(
            "update public.pos_device set outbox_reported_at = now() where id = %s", (device,)
        )
    before = _version(db_url, device)
    rig.push(device)
    assert _reported_at_is_null(db_url, device)
    assert _version(db_url, device) == before + 1  # the early write; `begin` finds it empty


def test_emptying_the_report_before_a_push_is_one_call(rig: Rig, db_url: str) -> None:
    """Item 6: the short transaction was six round trips (begin, role, push key, lock timeout,
    update, commit); the function does the middle in one."""
    device = rig.device()
    with psycopg.connect(db_url) as c:
        c.execute("update public.pos_device set outbox_reported_at = now() where id = %s", (device,))
    with Wire(db_url) as wire, psycopg.connect(wire.url) as conn:
        conn.commit()
        before = wire.round_trips
        push_store.forget_outbox_report(conn, device, rig.token_hashes[device])
        assert wire.round_trips - before <= 4
    assert _reported_at_is_null(db_url, device)
