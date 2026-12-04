"""TM-162: two devices push the same check at the same moment.

A push takes its location's sync lock first (`app.pos_push_begin`), so the second one waits for
the first to commit and then reads, merges and writes after it: nothing is applied twice, no line
is lost, and neither can wait for a row the other holds (no deadlock). pgTAP runs in one
transaction and cannot show this; real connections do. A third connection holds the lock while
both pushes start, and the test polls `pg_locks` until both wait for it, as in
packages/contracts/tests/test_sync_seq_db.py: if a push did not wait, it would finish by itself
and the test fails at once.
"""

import time
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from psycopg.types.json import Jsonb
from push_rig import Rig, at

from mermia_api.pos.push_apply import _CLASH
from tamal_contracts.sync import PushOutcome, PushRejection, PushResponse

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]

LOCK_TIMEOUT = "-c lock_timeout=60s"  # a stuck lock fails the test instead of hanging it
BLOCKED_POLLS = 600
BLOCKED_STEP_S = 0.1
RESULT_TIMEOUT_S = 90


def backend(db_url: str) -> Conn:
    conn = psycopg.connect(db_url, options=LOCK_TIMEOUT)
    conn.execute("set role service_role")
    conn.commit()
    return conn


def wait_until_blocked(db_url: str, pid: int, outcome: Future[Any]) -> None:
    with psycopg.connect(db_url, autocommit=True) as watcher:
        for _ in range(BLOCKED_POLLS):
            row = watcher.execute(
                "select count(*) from pg_locks where pid = %s and not granted", (pid,)
            ).fetchone()
            if row is not None and row[0]:
                return
            if outcome.done():
                pytest.fail(f"the push did not wait for the location's lock: {outcome.result()}")
            time.sleep(BLOCKED_STEP_S)
    pytest.fail("the push never waited for the location's lock")


def test_two_devices_pushing_one_check_at_once_are_merged_one_after_the_other(
    rig: Rig, db_url: str
) -> None:
    a, b = rig.device(), rig.device()
    waiter = rig.person("waiter")
    sessions = {d: rig.session(d, waiter, at(-1)) for d in (a, b)}
    check = uuid4()
    opened = rig.order(a, waiter, check=check)
    rig.push(a, orders=[opened], sessions=[sessions[a]])
    rig.push(b, sessions=[sessions[b]])
    # offline, each device adds a line to the same check
    copies = {
        device: rig.order(
            a,
            waiter,
            [rig.line(device, check, waiter, price=price, t=t)],
            check=check,
            id=opened.id,
            folio=opened.folio,
            updated_at=at(t),
        )
        for device, price, t in ((a, 2800, 2), (b, 4500, 3))
    }

    with (
        psycopg.connect(db_url) as holder,
        backend(db_url) as conn_a,
        backend(db_url) as conn_b,
        ThreadPoolExecutor(max_workers=2) as pool,
    ):
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))

        def push(device: UUID, conn: Conn) -> PushResponse:
            return rig.push(device, orders=[copies[device]], location=rig.here, conn=conn)

        pushes = {
            device: (conn.info.backend_pid, pool.submit(push, device, conn))
            for device, conn in ((a, conn_a), (b, conn_b))
        }
        for pid, outcome in pushes.values():
            wait_until_blocked(db_url, pid, outcome)
        holder.rollback()  # both go, one after the other
        answers = [outcome.result(timeout=RESULT_TIMEOUT_S) for _, outcome in pushes.values()]

    assert sorted(answer.results[0].outcome for answer in answers) == [PushOutcome.merged] * 2
    stored = rig.stored(opened.id)
    assert stored is not None
    assert sorted(line.price for line in stored.lines) == [2800, 4500]
    assert stored.totals.total == 2800 + 4500 and stored.flags == []
    assert (
        rig.count("select count(*) from public.pos_order_line where order_id = %s", opened.id) == 2
    )

    # and again, both together, with nothing new: each answers unchanged and writes nothing
    head = rig.head()
    with backend(db_url) as conn_a, backend(db_url) as conn_b, ThreadPoolExecutor(2) as pool:
        again = [
            pool.submit(rig.push, d, orders=[copies[d]], location=rig.here, conn=c)
            for d, c in ((a, conn_a), (b, conn_b))
        ]
        assert [f.result(timeout=RESULT_TIMEOUT_S).results[0].outcome for f in again] == [
            PushOutcome.unchanged
        ] * 2
    assert rig.head() == head


def test_an_id_stored_meanwhile_at_another_location_rejects_the_document(
    rig: Rig, db_url: str
) -> None:
    """Pushes of two locations take two locks. When the other one stores a line id first, this
    push's check of the ids cannot see it yet; its insert waits, then meets that row, leaves it
    alone and rejects its own document instead of writing over the other order's line."""
    here, far = rig.device(), rig.device(rig.there)
    waiter = rig.person("waiter")
    far_check, here_check = uuid4(), uuid4()
    taken = rig.line(far, far_check, waiter)
    theirs = rig.order(far, waiter, [taken], check=far_check, location_id=rig.there)
    copied = taken.model_copy(update={"check_id": here_check, "device_id": here})
    mine = rig.order(here, waiter, [copied], check=here_check)

    with (
        backend(db_url) as other,
        backend(db_url) as conn,
        ThreadPoolExecutor(max_workers=1) as pool,
    ):
        other.execute(
            "select app.pos_push_write_order(%s, %s)",
            (far, Jsonb(theirs.model_dump(mode="json"))),
        )  # not committed yet: the line id is taken, and no one else sees it
        outcome = pool.submit(rig.push, here, orders=[mine], location=rig.here, conn=conn)
        wait_until_blocked(db_url, conn.info.backend_pid, outcome)
        other.commit()
        answer = outcome.result(timeout=RESULT_TIMEOUT_S)

    result = answer.results[0]
    assert (result.outcome, result.code, result.message) == (
        PushOutcome.rejected,
        PushRejection.invalid,
        _CLASH,
    )
    assert rig.stored(mine.id) is None
    stored = rig.stored(theirs.id)
    assert stored is not None and [x.check_id for x in stored.lines] == [far_check]
