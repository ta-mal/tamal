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
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from reproject_rig import broken_for, chunks, listed_days, on_day, refused
from sales_rig import found, gap, on, paid_order

from mermia_api.pos import push_apply, reproject_job, sales_facts, sales_reproject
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
    # Filling the day takes 10 pushes of 100 orders; a slow runner can take more than a push's
    # real 8 s cap (`transaction_timeout`) for one of them and the server ends the connection
    # (CI, 2026-12-11). The setup is not under test: no cap for it. The test below is about the
    # job's lock holds, which it measures itself.
    # TODO: #575 the two wall-clock assertions at the end; the same cap in test_cutover_batches_db
    monkeypatch.setattr(push_apply, "PUSH_TIMEOUT", "0")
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


def test_the_first_call_of_a_chunk_takes_the_sync_lock_and_holds_it_to_the_commit(
    rig: Rig, db_url: str
) -> None:
    """#375 (1): the once-a-transaction lock still locks on its first call. A push's wait for the
    location (a short lock limit here) runs out while a chunk's transaction is open, after its
    first call and after a second one, and goes through once it commits."""
    tablet = rig.device()
    order = paid_order(rig, tablet, rig.person("cashier"), on(DAY), 2800)
    rig.push(tablet, orders=[order])

    def a_push_gets_in(push: psycopg.Connection[Any]) -> bool:
        try:
            with push.transaction():
                push.execute("set local lock_timeout = '200ms'")
                push.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        except psycopg.errors.LockNotAvailable:
            return False
        return True

    with (
        psycopg.connect(db_url) as chunk,
        psycopg.connect(db_url, autocommit=True) as push,
    ):
        chunk.execute("set role service_role")
        push.execute("set role service_role")
        assert a_push_gets_in(push)
        chunk.execute("select * from app.pos_sales_orders_of(%s, %s)", (rig.tenant, [order.id]))
        assert not a_push_gets_in(push)  # the first call locked the location
        chunk.execute("select * from app.pos_sales_orders_of(%s, %s)", (rig.tenant, [order.id]))
        assert not a_push_gets_in(push)  # asked again: still held
        chunk.commit()
        assert a_push_gets_in(push)


def test_a_chunk_counts_the_next_list_call_before_it_starts_one(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#375 (2): each call lists `LIST_ORDERS` stored documents before its first order. A chunk
    whose orders are quick but whose list call is slow ends before the next list call would take
    it past its time, not after."""
    sick = [refused(rig, monkeypatch, DAY) for _ in range(2 * reproject_job.LIST_ORDERS)]
    ours = {o.id for o in sick}
    now = [0.0]
    real = sales_reproject.reproject_in

    def timed(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        if not set(kwargs["order_ids"]) <= ours:  # the seed's own listed days
            return real(conn, tenant_id, **kwargs)
        now[0] += 0.085  # the list call
        more = kwargs.pop("more")

        def order_then_more() -> bool:
            now[0] += 0.01  # one order
            return bool(more())

        return real(conn, tenant_id, more=order_then_more, **kwargs)

    monkeypatch.setattr(sales_reproject, "reproject_in", timed)
    chunk = Chunk(orders=100, seconds=0.25, clock=lambda: now[0])

    result = reproject_job.heal(rig.conn, only=[rig.tenant], chunk=chunk)

    run = result.tenants[rig.tenant]
    assert run.failed == 0
    assert [gap(rig, o.id) for o in sick] == [None] * len(sick)
    # one list call and 10 orders take 0.185 s; the average order (0.0185 s) hides that the next
    # step is a list call and an order (0.095 s): taking it would end at 0.28 s
    assert run.longest_hold_s <= 0.25, f"a chunk held the lock {run.longest_hold_s:.3f}s"


def test_a_call_with_order_ids_takes_no_location_or_days(rig: Rig) -> None:
    """#375 (4): `reproject_in(order_ids=...)` lists exactly those orders; a location or days
    given with them would be ignored, so the call refuses them."""
    with sales_reproject.backend(rig.conn), pytest.raises(ValueError, match="order_ids"):
        sales_reproject.reproject_in(
            rig.conn, rig.tenant, order_ids=[uuid4()], location_id=rig.here, days=(DAY, DAY)
        )


def _id(order: Any) -> UUID:
    return UUID(str(order.id))
