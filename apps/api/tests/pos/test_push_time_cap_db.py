"""TM-294: a time cap on the whole push while it holds its location's lock.

`statement_timeout` limits one statement, so a push that runs many statements, or a long merge in
Python between them, could hold the location's sync lock far longer and make every other tablet
of the location time out on it. From the moment the lock is taken the push gets
`push_apply.PUSH_TIMEOUT` in all (Postgres 17's `transaction_timeout`): past it the server ends the
transaction and the connection, which rolls back everything and frees the lock even while Python
is still busy. The device gets the retryable `503` and sends the same push again.

The limits are scaled down here so the test is quick; the real values are compared in the last
test.
"""

import threading
import time
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig

from mermia_api.pos import push_apply, push_store
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]
CAP = "600ms"
SLOW_S = 0.4
"""Each document's write takes this long, so a push of three holds the lock past CAP."""


def seconds(text: str) -> float:
    return float(text[:-2]) / 1000 if text.endswith("ms") else float(text[:-1])


def backend(db_url: str) -> Conn:
    conn = psycopg.connect(db_url)
    conn.execute("set role service_role")
    conn.execute("set app.today = '2026-12-03'")
    conn.commit()
    return conn


@pytest.fixture
def slow_writes(monkeypatch: pytest.MonkeyPatch) -> None:
    write_all = push_store.write_all

    def slow(
        conn: push_store.Conn, device_id: UUID, tenant_id: UUID, items: Any
    ) -> list[push_store.Written]:
        time.sleep(SLOW_S * len(items))  # TM-523: one call writes them all
        return write_all(conn, device_id, tenant_id, items)

    monkeypatch.setattr(push_store, "write_all", slow)


def test_a_push_past_the_cap_rolls_back_whole_and_frees_the_lock(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, slow_writes: None
) -> None:
    monkeypatch.setattr(push_apply, "PUSH_TIMEOUT", CAP)
    tablet, other = rig.device(), rig.device()
    waiter = rig.person("waiter")
    orders = [rig.order(tablet, waiter) for _ in range(3)]
    before = rig.head()
    with backend(db_url) as conn:
        started = time.monotonic()
        with pytest.raises(psycopg.errors.TransactionTimeout):
            rig.push(tablet, orders=orders, conn=conn)
        assert time.monotonic() - started < 3 * SLOW_S + 1, "stopped near the cap"
        assert conn.closed, "the server ends the connection: the pool must not reuse it"
    assert all(rig.stored(order.id) is None for order in orders), "nothing half-written"
    assert rig.head() == before, "no sync number taken"
    # the location is free: another tablet's push (one write, inside the cap) goes through
    quick = rig.order(other, waiter)
    with backend(db_url) as conn:
        conn.execute("set lock_timeout = '200ms'")
        conn.commit()
        assert rig.push(other, orders=[quick], conn=conn).results[0].outcome is (
            PushOutcome.applied
        )


def test_the_wait_for_the_location_lock_does_not_count(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The cap starts once the lock is held: a push that waited longer than the cap behind
    another tablet's push still gets its whole time."""
    monkeypatch.setattr(push_apply, "PUSH_TIMEOUT", CAP)
    tablet = rig.device()
    order = rig.order(tablet, rig.person("waiter"))
    with psycopg.connect(db_url) as holder, backend(db_url) as conn:
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        release = threading.Timer(2 * seconds(CAP), holder.rollback)
        release.start()
        try:
            answer = rig.push(tablet, orders=[order], conn=conn)
        finally:
            release.join()
    assert answer.results[0].outcome is PushOutcome.applied


def test_a_push_within_the_cap_is_untouched(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, slow_writes: None
) -> None:
    monkeypatch.setattr(push_apply, "PUSH_TIMEOUT", CAP)
    tablet = rig.device()
    order = rig.order(tablet, rig.person("waiter"))
    with backend(db_url) as conn:
        assert rig.push(tablet, orders=[order], conn=conn).results[0].outcome is (
            PushOutcome.applied
        )
        # the cap ends with the push: the connection lives on past it
        time.sleep(seconds(CAP) + 0.2)
        conn.execute("select 1")
    assert rig.stored(order.id) is not None


def test_the_real_cap_fits_between_the_other_limits() -> None:
    """The next push of the location waits LOCK_TIMEOUT for the lock: a cap below it means one
    push alone never makes the next one time out. An un-pairing waits `device_admin.LOCK_TIMEOUT`
    for the one push its device may have in flight (TM-327); a normal push ends far inside it.
    The statement limit stays the guard of the one statement that waits for the lock."""
    assert seconds(push_apply.PUSH_TIMEOUT) < seconds(push_apply.LOCK_TIMEOUT)
    assert seconds(push_apply.LOCK_TIMEOUT) < seconds(push_apply.STATEMENT_TIMEOUT)
