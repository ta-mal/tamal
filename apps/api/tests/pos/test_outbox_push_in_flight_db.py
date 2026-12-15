"""#904: the freshness gate (contract section 9) never calls a device fresh while a push of it is
in flight, nor after one that landed since its last report.

A push holds its device's row from its start to its commit, so a pull's report written in that time
waits (a second) and gives up: the older report would stand, possibly "empty" and recent, while the
device sends a payment. The gate is `app.pos_device_outbox_is_fresh`: false when the row is held,
when no count or time was reported, when the report is older than the window, or when the count is
not 0; and a push empties the report when it begins, so what it replaces never stands after it.
"""

import threading
import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any
from uuid import UUID

import psycopg
import pytest
from fastapi.testclient import TestClient
from push_rig import Rig
from route_rig import Clock, auth, client, give_token

from mermia_api.pos import push_apply, push_store

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
WINDOW_S = 90
WAIT_S, STEP_S = 20.0, 0.05


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def api(db_url: str, clock: Clock) -> Iterator[TestClient]:
    with client(db_url, clock) as c:
        yield c


def _cursor(api: TestClient, token: str, location: UUID) -> str:
    answer = api.get("/v1/pos/snapshot", params={"location_id": str(location)}, headers=auth(token))
    assert answer.status_code == 200, answer.text
    return str(answer.json()["cursor"])


def _pull(api: TestClient, token: str, location: UUID, cursor: str, count: str = "0") -> int:
    query = {"location_id": str(location), "cursor": cursor, "outbox_count": count}
    return api.get("/v1/pos/sync/pull", params=query, headers=auth(token)).status_code


def _fresh(db_url: str, device: UUID) -> bool:
    """What the gate says, from a connection of its own (the caller's transaction ends here)."""
    with psycopg.connect(db_url, autocommit=True) as c:
        c.execute("set role service_role")
        row = c.execute(
            "select app.pos_device_outbox_is_fresh(%s, make_interval(secs => %s))",
            (device, WINDOW_S),
        ).fetchone()
    assert row is not None
    return bool(row[0])


def _reported_at_is_null(db_url: str, device: UUID) -> bool:
    with psycopg.connect(db_url) as c:
        c.execute("set role service_role")
        row = c.execute(
            "select outbox_reported_at is null from public.pos_device where id = %s", (device,)
        ).fetchone()
    assert row is not None
    return bool(row[0])


def _held(db_url: str, device: UUID) -> bool:
    """Whether another transaction holds the device's row (a push that has begun)."""
    with psycopg.connect(db_url, autocommit=True) as c:
        c.execute("set role service_role")
        row = c.execute(
            "select id from public.pos_device where id = %s for share skip locked", (device,)
        ).fetchone()
    return row is None


def _until(what: str, test: Any) -> None:
    deadline = time.monotonic() + WAIT_S
    while not test():
        assert time.monotonic() < deadline, f"timed out waiting for {what}"
        time.sleep(STEP_S)


def test_an_empty_recent_report_is_fresh_and_nothing_else_is(
    rig: Rig, api: TestClient, db_url: str
) -> None:
    device = rig.device()
    token = give_token(rig, device)
    cursor = _cursor(api, token, rig.here)
    assert not _fresh(db_url, device)  # never pulled
    assert _pull(api, token, rig.here, cursor, count="2") == 200
    assert not _fresh(db_url, device)  # something waits
    assert _pull(api, token, rig.here, cursor, count="0") == 200
    assert _fresh(db_url, device)
    with psycopg.connect(db_url) as c:
        c.execute(
            "update public.pos_device set outbox_reported_at = now() - interval '91 seconds' "
            "where id = %s",
            (device,),
        )
    assert not _fresh(db_url, device)  # too old
    assert not _fresh(db_url, UUID(int=0))  # a device that is not there
    with psycopg.connect(db_url) as c:  # reported, then paired again
        c.execute(
            "update public.pos_device set outbox_reported_at = now(), "
            "paired_at = now() + interval '1 second' where id = %s",
            (device,),
        )
    assert not _fresh(db_url, device)


def test_a_push_in_flight_is_not_fresh_and_its_commit_leaves_the_report_empty(
    rig: Rig, api: TestClient, db_url: str
) -> None:
    device = rig.device()
    token = give_token(rig, device)
    cursor = _cursor(api, token, rig.here)
    assert _pull(api, token, rig.here, cursor) == 200
    assert _fresh(db_url, device)
    with psycopg.connect(db_url) as push:  # a push that has begun and has not committed
        push.execute("set local role service_role")
        push_store.begin(push, device, rig.token_hashes[device])
        assert not _fresh(db_url, device)  # the row is held
        assert _pull(api, token, rig.here, cursor) == 200  # its report waits a second, gives up
        assert not _fresh(db_url, device)
        push.commit()
    assert _reported_at_is_null(db_url, device)  # the report before the push no longer stands
    assert not _fresh(db_url, device)
    assert _pull(api, token, rig.here, cursor) == 200
    assert _fresh(db_url, device)  # the next pull, after the push, says


def test_a_push_and_a_pull_at_the_same_time_never_leave_the_device_fresh(
    rig: Rig, api: TestClient, db_url: str
) -> None:
    """The push waits for the location's lock inside its transaction, so it is in flight for as
    long as the test holds that lock; a pull comes in meanwhile."""
    device = rig.device()
    token = give_token(rig, device)
    cursor = _cursor(api, token, rig.here)
    assert _pull(api, token, rig.here, cursor) == 200
    assert _fresh(db_url, device)
    started = threading.Event()

    def send() -> None:
        with psycopg.connect(db_url) as mine:
            started.set()
            rig.push(device, conn=mine)

    with psycopg.connect(db_url) as holder, ThreadPoolExecutor(max_workers=2) as pool:
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        sending: Future[None] = pool.submit(send)
        assert started.wait(WAIT_S)
        _until("the push to hold the device", lambda: _held(db_url, device))
        assert not _fresh(db_url, device)
        pulling = pool.submit(_pull, api, token, rig.here, cursor)
        assert pulling.result(timeout=WAIT_S) == 200
        assert not _fresh(db_url, device)  # still in flight
        holder.rollback()  # the location's lock goes: the push runs and commits
        sending.result(timeout=WAIT_S)
    assert not _fresh(db_url, device)  # the pull's report was lost, the old one is gone
    assert _pull(api, token, rig.here, cursor) == 200
    assert _fresh(db_url, device)


def test_a_push_that_cannot_empty_the_report_is_not_run(
    rig: Rig, api: TestClient, db_url: str
) -> None:
    """A rename or un-pairing holds the row: the push waits a second for it and is refused
    (the route answers 503) rather than run with the old report standing."""
    device = rig.device()
    token = give_token(rig, device)
    cursor = _cursor(api, token, rig.here)
    assert _pull(api, token, rig.here, cursor) == 200
    with psycopg.connect(db_url) as holder, psycopg.connect(db_url) as mine:
        holder.execute("select 1 from public.pos_device where id = %s for update", (device,))
        started = time.monotonic()
        with pytest.raises(psycopg.errors.LockNotAvailable):
            rig.push(device, conn=mine)
        # The early write gives up after a second; without it `begin` gives up only at the push's
        # own limit (10 s) with the same error, so the error alone proves nothing (#911).
        assert time.monotonic() - started < 3
        holder.rollback()
    assert _reported_at_is_null(db_url, device) is False  # nothing was written
    assert _fresh(db_url, device)


def test_a_push_that_rolls_back_does_not_bring_the_old_report_back(
    rig: Rig, api: TestClient, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The report was "empty"; the push gives up on the location's lock and writes nothing, yet
    the device did send: the gate stays closed until a pull taken after it."""
    monkeypatch.setattr(push_apply, "LOCK_TIMEOUT", "300ms")
    device = rig.device()
    token = give_token(rig, device)
    cursor = _cursor(api, token, rig.here)
    assert _pull(api, token, rig.here, cursor) == 200
    assert _fresh(db_url, device)
    with psycopg.connect(db_url) as holder, psycopg.connect(db_url) as mine:
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        with pytest.raises(psycopg.errors.LockNotAvailable):
            rig.push(device, conn=mine)
        assert not _fresh(db_url, device)
        holder.rollback()
    assert _reported_at_is_null(db_url, device)
    assert not _fresh(db_url, device)
    assert _pull(api, token, rig.here, cursor) == 200
    assert _fresh(db_url, device)
