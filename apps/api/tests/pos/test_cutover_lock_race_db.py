"""TM-316: the cut-over date has its own lock, not the location's sync counter.

An SR batch that becomes applied (trigger `app.pos_sales_sr_guard`), a change of the date
(`app.pos_sales_set_cutover`) and the hourly re-project (`reproject_job`) take a per-location
advisory lock. The guard used to take the sync counter: an SR import that also creates a menu
item held location X's counter, and at its commit the deferred `record_catalog_change` locks
every location's counter in id order; a concurrent catalog write took location A (before X),
waited for X, and the import waited for A: deadlock (40P01), the import rolled back. Real
connections show it; pgTAP runs in one transaction and cannot. The deferred triggers are fired
with `set constraints all immediate`, so nothing here commits.
"""

import time
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig
from sales_rig import OWNER

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]

DAY = "2027-03-01"
COUNTER_FOR_UPDATE = """select 1 from public.sync_counter c
                        where c.tenant_id = %s and c.location_id = %s for update"""
POLLS, STEP_S, RESULT_TIMEOUT_S = 100, 0.1, 60


def _connect(db_url: str, role: str = "postgres") -> Conn:
    conn = psycopg.connect(db_url, options="-c lock_timeout=20s")
    conn.execute(f"set role {role}")
    conn.execute("set app.today = '2027-06-30'")
    conn.commit()
    return conn


def _apply_sr_batch(conn: Conn, tenant: UUID, location: UUID) -> None:
    """An SR sales batch of DAY at `location` becomes applied (the guard runs), not committed."""
    sr = conn.execute(
        """select source_id, parser, split_part(slice_key, ':', 1) || ':'
                  || split_part(slice_key, ':', 2) from public.import_batch
           where tenant_id = %s and location_id = %s and status = 'applied'
             and parser <> 'tamal_pos@v1'
             and slice_key ~ ':\\d{4}-\\d{2}-\\d{2}:\\d{4}-\\d{2}-\\d{2}$'
           order by id limit 1""",
        (tenant, location),
    ).fetchone()
    assert sr is not None, "the seed has an applied SR sales batch at the location"
    conn.execute(
        """insert into public.import_batch
             (tenant_id, source_id, location_id, parser, slice_key, status, applied_at)
           values (%s, %s, %s, %s, %s, 'applied', now())""",
        (tenant, sr[0], location, sr[1], f"{sr[2]}:{DAY}:{DAY}"),
    )


def _items(conn: Conn, tenant: UUID) -> list[UUID]:
    rows = conn.execute(
        "select id from public.menu_item where tenant_id = %s order by id limit 1", (tenant,)
    ).fetchall()
    assert rows
    return [r[0] for r in rows]


def _touch_item(conn: Conn, item: UUID) -> None:
    """A catalog write: its deferred trigger locks every location's sync counter at the commit
    (`app.record_catalog_change`)."""
    conn.execute("update public.menu_item set name = name where id = %s", (item,))


def _wait_done_or_blocked(db_url: str, pid: int, outcome: Future[Any]) -> None:
    with psycopg.connect(db_url, autocommit=True) as watcher:
        for _ in range(POLLS):
            if outcome.done():
                return
            row = watcher.execute(
                "select count(*) from pg_locks where pid = %s and not granted", (pid,)
            ).fetchone()
            if row is not None and row[0]:
                return
            time.sleep(STEP_S)
    pytest.fail("the catalog write neither finished nor waited")


def test_an_sr_import_that_writes_the_catalog_does_not_deadlock_with_a_catalog_write(
    rig: Rig, db_url: str
) -> None:
    here, there = sorted([rig.here, rig.there])  # the counters are locked in id order
    with _connect(db_url) as setup:  # both counters exist before the race
        setup.execute("select app.lock_sync(%s, %s), app.lock_sync(%s, %s)",
                      (rig.tenant, here, rig.tenant, there))  # fmt: skip
        setup.commit()
    with _connect(db_url) as imp, _connect(db_url) as cat, ThreadPoolExecutor(1) as pool:
        # The catalog write's commit locks every counter of the tenant in id order (the
        # statement of app.record_catalog_change, split in two to pin the interleaving): A first.
        cat.execute(COUNTER_FOR_UPDATE, (rig.tenant, here))
        mine = _items(imp, rig.tenant)[0]
        _apply_sr_batch(imp, rig.tenant, there)  # the guard runs for X, the later location
        _touch_item(imp, mine)  # the import also writes the catalog: deferred to its commit

        def catalog_write() -> None:
            cat.execute(COUNTER_FOR_UPDATE, (rig.tenant, there))  # then X

        outcome = pool.submit(catalog_write)
        _wait_done_or_blocked(db_url, cat.info.backend_pid, outcome)
        if outcome.done():  # X was free: the catalog write ends, and then the import's turn
            outcome.result()
            cat.rollback()
        imp.execute("set constraints all immediate")  # was 40P01 here or in the catalog write
        outcome.result(timeout=RESULT_TIMEOUT_S)
        imp.rollback()
        cat.rollback()


def test_an_sr_apply_does_not_wait_for_a_push_holding_the_locations_sync_lock(
    rig: Rig, db_url: str
) -> None:
    with _connect(db_url, "service_role") as push, _connect(db_url) as imp:
        push.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        imp.execute("set lock_timeout = '1s'")
        _apply_sr_batch(imp, rig.tenant, rig.here)  # was: waits for the push, 55P03
        imp.rollback()
        push.rollback()


def test_a_date_change_waits_for_the_re_project_holding_the_locations_cutover_lock(
    rig: Rig, db_url: str
) -> None:
    with _connect(db_url, "service_role") as job, _connect(db_url, "service_role") as person:
        taken = job.execute(
            "select app.pos_sales_try_cutover_lock(%s, %s)", (rig.tenant, rig.here)
        ).fetchone()
        assert taken == (True,)
        again = person.execute(
            "select app.pos_sales_try_cutover_lock(%s, %s)", (rig.tenant, rig.here)
        ).fetchone()
        assert again == (False,)  # one holder at a time
        person.rollback()

        person.execute("set lock_timeout = '1s'")
        with pytest.raises(psycopg.errors.LockNotAvailable):
            person.execute(
                "select app.pos_sales_set_cutover(%s, %s, %s, %s, 2000)",
                (rig.tenant, rig.here, DAY, OWNER),
            )
        person.rollback()
        job.rollback()

        # the lock is the location's: the other location's date changes meanwhile
        job.execute("select app.pos_sales_try_cutover_lock(%s, %s)", (rig.tenant, rig.here))
        person.execute("set lock_timeout = '1s'")
        other = person.execute(
            "select app.pos_sales_set_cutover(%s, %s, %s, %s, 2000)",
            (rig.tenant, rig.there, DAY, OWNER),
        ).fetchone()
        assert other is not None and other[0]["code"] == "set"
        person.rollback()
        job.rollback()
