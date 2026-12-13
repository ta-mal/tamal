"""TM-369, TM-370, TM-372, TM-373: small fixes to the hourly re-project job (`reproject_job`).

- #369: an order whose facts the database refuses on every projection is logged at ERROR once,
  the run that first refuses it; the hourly runs after that log it at INFO (the tenant's `stuck`
  line keeps the alert) and the run's counts still show it.
- #370: a run a shutdown cut short says so in its summary line, and its counts are exact.
- #372: a chunk that fails still counts toward the longest hold of the sync lock.
- #373: a chunk lists its orders in one call and takes the sync lock once.
"""

import datetime as dt
import logging
import threading
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from reproject_rig import broken, broken_for, days_of, listed_days, refused
from sales_rig import gap, on, paid_order

from mermia_api.pos import reproject_job, sales_facts, sales_reproject
from mermia_api.pos.reproject_job import Chunk

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
REFUSALS = "pos sales facts of order"


def _levels(caplog: pytest.LogCaptureFixture, order_id: UUID) -> list[int]:
    """The levels of the lines that say the order's facts were refused."""
    return [
        r.levelno
        for r in caplog.records
        if r.name == sales_reproject.__name__
        and REFUSALS in r.getMessage()
        and "not written" in r.getMessage()
        and str(order_id) in r.getMessage()
    ]


def _missing(rig: Rig, monkeypatch: pytest.MonkeyPatch, day: dt.date) -> Any:
    """A paid order of `day` with no ticket (its push wrote no facts): gap `missing`."""
    tablet = rig.device()
    order = paid_order(rig, tablet, rig.person("cashier"), on(day), 2800)
    with monkeypatch.context() as m:
        m.setattr(sales_facts, "project", lambda document: None)
        rig.push(tablet, orders=[order])
    assert gap(rig, order.id) == "missing"
    return order


def test_an_order_already_refused_is_not_logged_at_error_again_every_hour(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    order = refused(rig, monkeypatch, DAY)  # refused at its push: the push logged the ERROR
    monkeypatch.setattr(sales_facts, "project", broken)  # and refused again on every re-project
    caplog.set_level(logging.INFO, logger=sales_reproject.__name__)
    caplog.clear()

    first = reproject_job.heal(rig.conn, only=[rig.tenant])
    second = reproject_job.heal(rig.conn, only=[rig.tenant])

    assert _levels(caplog, order.id) == [logging.INFO, logging.INFO]
    assert gap(rig, order.id) == "refused"
    for result in (first, second):  # still visible in the run's counts
        assert result.tenants[rig.tenant].stayed >= 1


def test_the_first_refusal_of_an_order_the_job_projects_stays_at_error_once(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    order = _missing(rig, monkeypatch, DAY)  # a new fault when the job first projects it
    monkeypatch.setattr(sales_facts, "project", broken_for({order.id}))
    caplog.set_level(logging.INFO, logger=sales_reproject.__name__)
    caplog.clear()

    reproject_job.heal(rig.conn, only=[rig.tenant])
    assert _levels(caplog, order.id) == [logging.ERROR]
    assert gap(rig, order.id) == "refused"

    caplog.clear()
    again = reproject_job.heal(rig.conn, only=[rig.tenant])
    assert _levels(caplog, order.id) == [logging.INFO]  # the same fault, an hour later
    assert again.tenants[rig.tenant].stayed >= 1


def test_the_pushes_own_refusal_is_still_logged_at_error(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger=sales_reproject.__name__)
    order = refused(rig, monkeypatch, DAY)
    assert _levels(caplog, order.id) == [logging.ERROR]


# --- #372: a chunk that fails still counts toward the longest hold -------------------------------


def test_a_chunk_that_fails_after_a_long_hold_is_counted_in_the_longest_hold(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused(rig, monkeypatch, DAY)
    now = [0.0]

    def waits_then_fails(conn: Any, tenant_id: UUID, **kwargs: Any) -> Any:
        now[0] += 7.0  # a statement waited on another lock while holding the sync lock
        raise psycopg.errors.LockNotAvailable("lock timeout")

    monkeypatch.setattr(sales_reproject, "reproject_in", waits_then_fails)

    result = reproject_job.heal(
        rig.conn, only=[rig.tenant], chunk=Chunk(clock=lambda: now[0], seconds=0.25)
    )

    run = result.tenants[rig.tenant]
    assert run.failed >= 1
    assert run.longest_hold_s == 7.0
    assert result.longest_hold_s() == 7.0


# --- #373: a chunk lists its orders in one call --------------------------------------------------


def _calls(monkeypatch: pytest.MonkeyPatch) -> list[list[UUID]]:
    """The order ids each `reproject_in` call of the job on DAY re-projected, in order."""
    seen: list[list[UUID]] = []
    real = sales_reproject.reproject_in

    def spy(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        done = real(conn, tenant_id, **kwargs)
        if days_of(conn, kwargs["order_ids"]) == {DAY}:
            seen.append(
                list(kwargs["order_ids"])[: done.orders] if done.cut else kwargs["order_ids"]
            )
        return done

    monkeypatch.setattr(sales_reproject, "reproject_in", spy)
    return seen


def test_a_chunk_re_projects_its_orders_in_calls_of_several_orders_not_one_call_each(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sick = [refused(rig, monkeypatch, DAY) for _ in range(12)]
    seen = _calls(monkeypatch)

    # 60 s, not the real 0.25 s: a slow runner must not split the calls by time (#375)
    result = reproject_job.heal(rig.conn, only=[rig.tenant], chunk=Chunk(orders=100, seconds=60))

    calls = [len(c) for c in seen]
    assert calls == [reproject_job.LIST_ORDERS, 12 - reproject_job.LIST_ORDERS]
    assert sorted(i for c in seen for i in c) == sorted(o.id for o in sick)  # each order once
    assert result.tenants[rig.tenant].failed == 0
    assert [gap(rig, o.id) for o in sick] == [None] * 12


def test_a_chunk_ends_before_the_order_that_would_take_it_past_its_time(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    sick = [refused(rig, monkeypatch, DAY) for _ in range(5)]
    seen = _calls(monkeypatch)
    now = [0.0]

    def clock() -> float:
        now[0] += 0.08  # every reading of the clock is 0.08 s later
        return now[0]

    # Each reading is 0.08 s later: after the first order the hold is 0.08 s and the next (1.5
    # times as long, plus the commit) would end near 0.2 s, so it runs; after the second the hold
    # is 0.16 s and a third would pass 0.25 s, so the chunk ends with two orders. (Stopping only
    # once 0.25 s is passed would take four.)
    result = reproject_job.heal(
        rig.conn, only=[rig.tenant], chunk=Chunk(orders=100, seconds=0.25, clock=clock)
    )

    assert [len(c) for c in seen] == [2, 2, 1]
    assert result.tenants[rig.tenant].failed == 0
    assert [gap(rig, o.id) for o in sick] == [None] * 5


# --- #370: a run a shutdown cut short says so ----------------------------------------------------


def _second_tenant(db_url: str) -> UUID:
    """A tenant created after the seed's: the job takes it second."""
    other = uuid4()
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute("insert into public.tenant (id, name) values (%s, 'Otra Taquería')", (other,))
    return other


def _drop_tenant(db_url: str, tenant: UUID) -> None:
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute("delete from public.tenant where id = %s", (tenant,))


def _stop_in_first_chunk(monkeypatch: pytest.MonkeyPatch) -> threading.Event:
    stop = threading.Event()
    real = sales_reproject.reproject_in

    def then_stop(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        stop.set()  # the service shuts down while the first chunk runs
        return real(conn, tenant_id, **kwargs)

    monkeypatch.setattr(sales_reproject, "reproject_in", then_stop)
    return stop


def test_a_stop_between_tenants_leaves_the_next_one_out_and_marks_the_result(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    older = refused(rig, monkeypatch, DAY - dt.timedelta(days=2))
    newer = refused(rig, monkeypatch, DAY)
    other = _second_tenant(db_url)
    try:
        stop = _stop_in_first_chunk(monkeypatch)
        listed = listed_days(rig)

        result = reproject_job.heal(rig.conn, only=[rig.tenant, other], stop=stop)

        assert list(result.tenants) == [rig.tenant]  # the second tenant was never reached
        run = result.tenants[rig.tenant]
        assert (gap(rig, newer.id), gap(rig, older.id)) == (None, "refused")
        assert (run.location_days, run.deferred, run.failed, run.stopped) == (
            1,
            listed - 1,  # every listed day but the one done
            0,
            True,
        )
        assert result.stopped
    finally:
        _drop_tenant(db_url, other)


def test_a_run_that_finishes_is_not_marked_stopped(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused(rig, monkeypatch, DAY)
    stop = threading.Event()  # never set

    result = reproject_job.heal(rig.conn, only=[rig.tenant], stop=stop)

    assert not result.stopped and not result.tenants[rig.tenant].stopped


def test_the_summary_line_says_when_the_run_was_cut_short_by_a_shutdown(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    refused(rig, monkeypatch, DAY)
    stop = _stop_in_first_chunk(monkeypatch)
    caplog.set_level(logging.INFO, logger=reproject_job.__name__)

    cut = reproject_job.run_job(db_url, stop, today=dt.date(2027, 6, 30))

    assert cut is not None and cut.stopped
    summary = [r.getMessage() for r in caplog.records if " on 127.0.0.1:" in r.getMessage()]
    assert len(summary) == 1 and "stopped early (shutdown)" in summary[0]

    caplog.clear()
    full = reproject_job.run_job(db_url, today=dt.date(2027, 6, 30))
    assert full is not None and not full.stopped
    summary = [r.getMessage() for r in caplog.records if " on 127.0.0.1:" in r.getMessage()]
    assert len(summary) == 1 and "stopped" not in summary[0]
