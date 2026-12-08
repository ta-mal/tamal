"""TM-352 and TM-351: the hourly job holds a location's sync lock only briefly, and a location-day
that never heals does not starve the others.

- #352: the job re-projects a location-day in chunks, each its own transaction: it commits, and
  so lets a waiting push in, after `Chunk.orders` orders or once it has held the lock for
  `Chunk.seconds`, whichever comes first. A run cut off between chunks keeps what it committed,
  and the next run finishes the day writing nothing twice (the re-project writes only what
  differs).
- #351: location-days the job has not tried yet go first, newest first; those it tried and that
  are still listed go after them, the one tried longest ago first (`reproject_job.Tried`, the
  scheduled job's memory between runs).
"""

import datetime as dt
import threading
import time
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig
from reproject_rig import broken_for, chunks, listed_days, on_day, refused
from sales_rig import found, gap, on, paid_order

from mermia_api.pos import reproject_job, sales_facts, sales_reproject
from mermia_api.pos.reproject_job import Chunk

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
LARGE_DAY = 1000
"""Paid orders on the large day: a busy taquería's Saturday (#352 measured 3.2 s for it)."""
PUSH_WAIT = "1s"
"""The probe's lock wait. A real push waits 10 s, but the cloud is 2 to 5 times slower than
this machine, so a hold the probe sees under 1 s here stays under a push's wait there."""


def test_a_push_never_waits_past_its_limit_while_the_job_heals_a_large_day(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    sick = refused(rig, monkeypatch, DAY)  # lists the day; the job re-projects all its orders
    tablet, cashier = rig.device(), rig.person("cashier")
    orders = [paid_order(rig, tablet, cashier, on(DAY), 2800, 1500, 900) for _ in range(LARGE_DAY)]
    for start in range(0, LARGE_DAY, 100):
        rig.push(tablet, orders=orders[start : start + 100])
    outcome: list[Any] = []

    def job() -> None:
        try:
            outcome.append(reproject_job.heal(rig.conn, only=[rig.tenant]))
        except Exception as error:  # surfaced by the assertion below
            outcome.append(error)

    worker = threading.Thread(target=job)
    waits: list[float] = []
    refusals = 0
    with psycopg.connect(
        db_url, autocommit=True
    ) as push:  # takes the lock a push takes first, as a push does
        push.execute("set role service_role")
        worker.start()
        while worker.is_alive():
            began = time.perf_counter()
            try:
                with push.transaction():
                    push.execute(f"set local lock_timeout = '{PUSH_WAIT}'")
                    push.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
            except psycopg.errors.LockNotAvailable:
                refusals += 1
            waits.append(time.perf_counter() - began)
            time.sleep(0.005)
        worker.join()

    assert len(outcome) == 1 and isinstance(outcome[0], reproject_job.HealResult), outcome
    run = outcome[0].tenants[rig.tenant]
    assert run.failed == 0
    assert gap(rig, sick.id) is None
    assert len(waits) >= 3  # the probe ran while the job did
    assert refusals == 0, f"{refusals} pushes timed out; longest wait {max(waits):.2f}s"
    assert 0 < run.longest_hold_s < 1.0


def test_each_transaction_re_projects_at_most_its_chunk_of_orders(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sick = [refused(rig, monkeypatch, DAY) for _ in range(3)]
    seen = chunks(monkeypatch)

    result = reproject_job.heal(rig.conn, only=[rig.tenant], chunk=Chunk(orders=1))

    assert on_day(seen, DAY) == [[o] for o in sorted(o.id for o in sick)]  # one a transaction
    run = result.tenants[rig.tenant]
    assert (run.location_days >= 1, run.healed >= 3, run.failed) == (True, True, 0)
    assert [gap(rig, o.id) for o in sick] == [None, None, None]


def test_a_chunk_commits_once_it_has_held_the_lock_for_its_time(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sick = [refused(rig, monkeypatch, DAY) for _ in range(3)]
    seen = chunks(monkeypatch)
    ticks = iter(range(1000))  # every reading of the clock is one second later

    chunk = Chunk(orders=100, seconds=0.5, clock=lambda: float(next(ticks)))
    result = reproject_job.heal(rig.conn, only=[rig.tenant], chunk=chunk)

    assert [len(c) for c in on_day(seen, DAY)] == [1, 1, 1]
    assert result.tenants[rig.tenant].failed == 0
    assert [gap(rig, o.id) for o in sick] == [None, None, None]


def test_a_day_cut_off_between_chunks_keeps_its_work_and_the_next_run_writes_nothing_twice(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second, third = sorted((refused(rig, monkeypatch, DAY) for _ in range(3)), key=_id)
    real = sales_reproject.reproject_in

    def cut(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        if second.id in kwargs["order_ids"]:
            raise psycopg.errors.LockNotAvailable("a push holds the location")
        return real(conn, tenant_id, **kwargs)

    with monkeypatch.context() as m:
        m.setattr(sales_reproject, "reproject_in", cut)
        cut_off = reproject_job.heal(rig.conn, only=[rig.tenant], chunk=Chunk(orders=1))

    run = cut_off.tenants[rig.tenant]
    assert run.failed == 1
    assert [gap(rig, o.id) for o in (first, second, third)] == [None, "refused", "refused"]
    kept = found(rig, first.id)

    reproject_job.heal(rig.conn, only=[rig.tenant], chunk=Chunk(orders=1))

    assert [gap(rig, o.id) for o in (first, second, third)] == [None, None, None]
    assert found(rig, first.id) == kept  # same row, same updated_at: nothing written twice
    seen = chunks(monkeypatch)
    again = reproject_job.heal(rig.conn, only=[rig.tenant], chunk=Chunk(orders=1))
    assert on_day(seen, DAY) == [] and again.tenants[rig.tenant].failed == 0


def test_a_stop_request_ends_the_run_after_the_chunk_in_progress(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#355 with #352: a shutdown waits for one chunk, not the rest of a large day."""
    first, second, third = sorted((refused(rig, monkeypatch, DAY) for _ in range(3)), key=_id)
    stop = threading.Event()
    real = sales_reproject.reproject_in

    def then_stop(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        stop.set()  # the service shuts down while the day's first chunk runs
        return real(conn, tenant_id, **kwargs)

    monkeypatch.setattr(sales_reproject, "reproject_in", then_stop)
    listed = listed_days(rig)

    result = reproject_job.heal(rig.conn, only=[rig.tenant], chunk=Chunk(orders=1), stop=stop)

    run = result.tenants[rig.tenant]
    assert [gap(rig, o.id) for o in (first, second, third)] == [None, "refused", "refused"]
    assert (run.location_days, run.healed, run.failed, run.deferred) == (
        0,
        1,
        0,
        listed,
    )  # the cut day and the rest


def test_a_day_that_never_heals_does_not_starve_an_older_one(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    never = refused(rig, monkeypatch, DAY)  # newer, and refused again on every re-project
    older = refused(rig, monkeypatch, DAY - dt.timedelta(days=2))
    monkeypatch.setattr(sales_facts, "project", broken_for({never.id}))
    tried = reproject_job.Tried()

    reproject_job.heal(rig.conn, only=[rig.tenant], max_location_days=1, tried=tried)
    assert (gap(rig, never.id), gap(rig, older.id)) == ("refused", "refused")  # newest first

    reproject_job.heal(rig.conn, only=[rig.tenant], max_location_days=1, tried=tried)
    assert gap(rig, older.id) is None  # the next hour, the day not tried yet goes first
    assert gap(rig, never.id) == "refused"


def _id(order: Any) -> UUID:
    return UUID(str(order.id))
