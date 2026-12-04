"""TM-287: the step of a pull that records the location's day (a write on a read path).

Real connections against the local database: the race of two first pulls of a day, the lock
timeout, the role switch, and a location of another tenant.
"""

import threading
import time
from typing import Any
from uuid import UUID, uuid4

import psycopg
import psycopg.errors
import pytest

from mermia_api.pos import sync_read
from mermia_api.pos.sync_read import (
    SyncDayBusy,
    encode_cursor,
    read_pull_page,
    read_snapshot_scope,
)

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]


def _role_conn(db_url: str, **kwargs: Any) -> Conn:
    c = psycopg.connect(db_url, **kwargs)
    c.execute("set role service_role")
    c.execute("set app.today = '2026-12-03'")
    c.commit()
    return c


def _forget_the_day(conn: Conn, tenant: UUID, loc: UUID) -> None:
    """Puts the location back to an earlier recorded day, so the next read records the 3rd."""
    conn.execute("select app.lock_sync(%s, %s)", (tenant, loc))
    conn.execute(
        "update public.sync_counter set dated_through = '2026-12-02' "
        "where tenant_id = %s and location_id = %s",
        (tenant, loc),
    )
    conn.commit()


def _wait_until_waiting_on_a_lock(db_url: str, pid: int) -> None:
    """Polls from a connection of its own until the backend `pid` waits on a lock (max 20 s)."""
    with psycopg.connect(db_url, autocommit=True) as watcher:
        for _ in range(200):
            row = watcher.execute(
                "select wait_event_type from pg_stat_activity where pid = %s", (pid,)
            ).fetchone()
            if row and row[0] == "Lock":
                return
            time.sleep(0.1)
    raise AssertionError("the loser never started waiting on the lock")


def test_the_loser_of_the_first_pull_of_the_day_race_reads_at_repeatable_read_too(
    db_url: str, place: tuple[UUID, UUID, UUID]
) -> None:
    """TM-287 F1: a pool whose default isolation is repeatable read must not fail the second
    first-of-day pull with 40001; the record step runs at read committed on its own."""
    tenant, here, _ = place
    with _role_conn(db_url) as setup:
        _forget_the_day(setup, tenant, here)
    winner = _role_conn(db_url)
    loser = _role_conn(db_url, options=r"-c default_transaction_isolation=repeatable\ read")
    try:
        assert loser.execute("show default_transaction_isolation").fetchone() == (
            "repeatable read",
        )
        loser.rollback()
        winner.execute("select app.record_sync_day(%s, %s)", (tenant, here))  # holds the lock
        outcome: list[object] = []

        def pull() -> None:
            try:
                outcome.append(read_pull_page(loser, tenant, here, encode_cursor(here, 0), 5))
            except Exception as error:  # the test reads it below
                outcome.append(error)

        thread = threading.Thread(target=pull)
        thread.start()
        _wait_until_waiting_on_a_lock(db_url, loser.info.backend_pid)
        winner.commit()
        thread.join(30)
        assert not thread.is_alive()
        assert len(outcome) == 1 and not isinstance(outcome[0], Exception), outcome
    finally:
        winner.close()
        loser.close()


def test_a_first_pull_of_the_day_behind_a_held_location_lock_gives_up_with_a_named_error(
    db_url: str, place: tuple[UUID, UUID, UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    """TM-287 F2/S1: it waits at most the lock timeout, then raises SyncDayBusy (retry later)."""
    tenant, here, _ = place
    monkeypatch.setattr(sync_read, "LOCK_TIMEOUT", "300ms")
    with _role_conn(db_url) as setup:
        _forget_the_day(setup, tenant, here)
    holder = _role_conn(db_url)
    reader = _role_conn(db_url)
    try:
        holder.execute("select app.lock_sync(%s, %s)", (tenant, here))
        started = time.monotonic()
        with pytest.raises(SyncDayBusy):
            read_pull_page(reader, tenant, here, encode_cursor(here, 0), 5)
        assert time.monotonic() - started < 10
        with pytest.raises(SyncDayBusy):
            read_snapshot_scope(reader, tenant, here)
        holder.rollback()
        assert read_pull_page(reader, tenant, here, encode_cursor(here, 0), 5)  # later it works
    finally:
        holder.close()
        reader.close()


_SESSION_STATE = (
    "select current_user, session_user, current_setting('role'), "
    "current_setting('lock_timeout'), current_setting('statement_timeout')"
)


def test_the_record_step_leaves_the_connections_role_and_timeouts_as_they_were(
    db_url: str, place: tuple[UUID, UUID, UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    """TM-287 S2: `set local role` and the timeouts end with the record transaction, on commit
    and on the busy path, so a pooled connection logged in as another role never keeps them."""
    tenant, here, _ = place
    monkeypatch.setattr(sync_read, "LOCK_TIMEOUT", "300ms")
    with psycopg.connect(db_url) as setup:  # the login role itself, no `set role`
        _forget_the_day(setup, tenant, here)
    holder = psycopg.connect(db_url)
    reader = psycopg.connect(db_url)  # no `set role`: the record step is the only switch
    try:
        reader.execute("set app.today = '2026-12-03'")
        reader.commit()
        before = reader.execute(_SESSION_STATE).fetchone()
        reader.rollback()
        assert before is not None and before[0] != "service_role", before

        holder.execute("select app.lock_sync(%s, %s)", (tenant, here))
        with pytest.raises(SyncDayBusy):
            read_pull_page(reader, tenant, here, encode_cursor(here, 0), 5)
        after_busy = reader.execute(_SESSION_STATE).fetchone()
        reader.rollback()
        assert after_busy == before

        holder.rollback()
        assert read_pull_page(reader, tenant, here, encode_cursor(here, 0), 5)
        after_pull = reader.execute(_SESSION_STATE).fetchone()
        reader.rollback()
        assert after_pull == before
    finally:
        holder.close()
        reader.close()


def test_a_location_of_another_tenant_is_refused(
    conn: Conn, place: tuple[UUID, UUID, UUID]
) -> None:
    """TM-287 F6: the day is recorded only for a location that belongs to the tenant."""
    tenant, here, _ = place
    other = conn.execute(
        "select id from public.tenant where id <> %s limit 1", (tenant,)
    ).fetchone()
    conn.rollback()
    stranger = other[0] if other else uuid4()
    with pytest.raises(psycopg.errors.NoDataFound):
        read_pull_page(conn, stranger, here, encode_cursor(here, 0), 5)
    with pytest.raises(psycopg.errors.NoDataFound):
        read_snapshot_scope(conn, stranger, here)
