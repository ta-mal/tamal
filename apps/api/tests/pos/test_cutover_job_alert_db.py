"""#399: the hourly job keeps re-counting a pending start-date move for a whole-run time budget
after every tenant's turn, and warns when a move stays pending for many runs in a row.

The cap of #393 (`max_move_chunks`) is for fairness; the budget is for total time. A leftover of
100,000 orders is scaled down here to 18 orders in chunks of 3 with a cap of 2 chunks a round.
"""

import datetime as dt
import itertools
import logging
import threading
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig
from sales_rig import ticket
from test_cutover_batches_db import _pending
from test_cutover_job_budget_db import _left_pending, no_date  # noqa: F401 (autouse fixture)
from test_reproject_job_polish_db import _drop_tenant, _second_tenant

from mermia_api.pos import cutover_drain, move_budget, reproject_job, sales_reproject
from mermia_api.pos.reproject_job import Chunk

pytestmark = pytest.mark.db

SMALL = Chunk(orders=3, seconds=60)  # the count of orders ends a chunk, never the clock


def test_a_large_leftover_is_finished_in_one_run_by_the_budget(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    orders = _left_pending(rig, monkeypatch, per_day=6)  # 18 orders: 6 chunks, 2 a round
    other = _second_tenant(db_url)
    pending_at_turn: dict[UUID, bool] = {}
    real = reproject_job._heal_tenant

    def spy(conn: Any, tenant: UUID, *args: Any) -> reproject_job.TenantHeal:
        with psycopg.connect(db_url) as watcher:
            row = watcher.execute(
                "select count(*) from public.pos_sales_cutover_pending where tenant_id = %s",
                (rig.tenant,),
            ).fetchone()
        pending_at_turn[tenant] = bool(row and row[0])
        return real(conn, tenant, *args)

    monkeypatch.setattr(reproject_job, "_heal_tenant", spy)
    try:
        result = reproject_job.heal(
            rig.conn, only=[rig.tenant, other], chunk=SMALL, max_move_chunks=2
        )
    finally:
        _drop_tenant(db_url, other)

    assert pending_at_turn[other]  # the cap still lets the next tenant's turn come first
    run = result.tenants[rig.tenant]
    assert (run.moves_done, run.moves_left) == (1, 0) and not result.stopped
    assert _pending(rig) is None
    assert all(ticket(rig, o.id) is not None for o in orders)


def test_the_budget_ends_the_run_when_it_is_spent(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    orders = _left_pending(rig, monkeypatch, per_day=6)
    ticks = itertools.count()  # one tick a read: began=0, then 1 (go on), then 2 (spent)

    result = reproject_job.heal(
        rig.conn,
        only=[rig.tenant],
        chunk=SMALL,
        max_move_chunks=2,
        move_budget_s=1.5,
        move_clock=lambda: float(next(ticks)),
    )

    run = result.tenants[rig.tenant]
    assert (run.moves_done, run.moves_left) == (0, 1)
    # the tenant's own turn did 2 chunks, the budget's one round 2 more; 2 chunks are left
    assert [ticket(rig, o.id) is not None for o in orders] == [True] * 12 + [False] * 6
    assert _pending(rig) is not None


def test_a_location_that_failed_in_the_tenants_turn_is_not_tried_again_in_the_budget(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#404: a chunk that failed (or was busy) in the tenant's own turn waits for the next run."""
    _left_pending(rig, monkeypatch, per_day=6)
    real = sales_reproject.reproject_in

    def always_fails(conn: Any, tenant_id: UUID, **kwargs: Any) -> Any:
        raise psycopg.errors.LockNotAvailable("a push holds the location")

    monkeypatch.setattr(sales_reproject, "reproject_in", always_fails)
    calls: list[UUID] = []
    real_drain = cutover_drain.drain

    def counting(conn: Any, tenant: UUID, location: UUID, **kwargs: Any) -> Any:
        calls.append(location)
        return real_drain(conn, tenant, location, **kwargs)

    monkeypatch.setattr(cutover_drain, "drain", counting)

    result = reproject_job.heal(
        rig.conn, only=[rig.tenant], chunk=SMALL, max_move_chunks=2, move_budget_s=300
    )

    assert calls == [rig.here]  # the tenant's own turn only
    assert result.tenants[rig.tenant].moves_left == 1
    monkeypatch.setattr(sales_reproject, "reproject_in", real)
    assert (
        reproject_job.heal(rig.conn, only=[rig.tenant], chunk=SMALL).tenants[rig.tenant].moves_done
        == 1
    )  # the next run finishes it


def test_a_shutdown_ends_the_budget_and_marks_the_run_stopped(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _left_pending(rig, monkeypatch, per_day=6)
    stop = threading.Event()
    real = reproject_job._heal_tenant

    def spy(conn: Any, *args: Any) -> reproject_job.TenantHeal:
        run = real(conn, *args)
        stop.set()  # the service shuts down once the tenant's own turn is over
        return run

    monkeypatch.setattr(reproject_job, "_heal_tenant", spy)

    result = reproject_job.heal(
        rig.conn, only=[rig.tenant], chunk=SMALL, max_move_chunks=2, stop=stop
    )

    assert result.stopped and result.tenants[rig.tenant].moves_left == 1
    assert _pending(rig) is not None


def _age_pending(db_url: str, rig: Rig, hours: int) -> None:
    """Makes the location's pending row `hours` old (committed, so the job's connection sees it)."""
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(
            "update public.pos_sales_cutover_pending"
            " set created_at = now() - make_interval(hours => %s) where tenant_id = %s",
            (hours, rig.tenant),
        )


def _run_once(rig: Rig, caplog: pytest.LogCaptureFixture, **kwargs: Any) -> list[str]:
    caplog.clear()
    reproject_job.heal(
        rig.conn,
        only=[rig.tenant],
        chunk=SMALL,
        max_move_chunks=1,
        move_budget_s=0,
        warn_after=dt.timedelta(hours=2),
        **kwargs,
    )
    return [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]


def test_a_move_pending_for_long_is_logged_as_a_warning(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    orders = _left_pending(rig, monkeypatch, per_day=6)  # 18 orders, 3 a run
    caplog.set_level(logging.INFO)

    assert _run_once(rig, caplog) == []  # just created: not yet pending for over 2 hours
    _age_pending(db_url, rig, hours=3)
    warned = _run_once(rig, caplog)  # 6 of 18 re-counted
    assert len(warned) == 1
    assert "pending for 3 hours, 12 orders left" in warned[0]
    assert str(rig.tenant) in warned[0] and not any(str(o.id) in warned[0] for o in orders)
    assert len(_run_once(rig, caplog)) == 1  # still pending and still old
    for _ in range(3):
        _run_once(rig, caplog)  # done
    assert _pending(rig) is None
    assert _run_once(rig, caplog) == []  # nothing pending: no warning


def test_a_shutdown_ends_the_warnings_too(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """#412: once `stop` is set the run logs no further warning (and counts no further orders)."""
    _left_pending(rig, monkeypatch, per_day=6)
    _age_pending(db_url, rig, hours=5)
    caplog.set_level(logging.INFO)
    stop = threading.Event()
    real = reproject_job._heal_tenant

    def spy(conn: Any, *args: Any) -> reproject_job.TenantHeal:
        run = real(conn, *args)
        stop.set()  # the service shuts down once the tenant's own turn is over
        return run

    monkeypatch.setattr(reproject_job, "_heal_tenant", spy)

    assert _run_once(rig, caplog, stop=stop) == []


def test_the_orders_left_in_a_warning_are_counted_up_to_a_cap(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """#412: a huge leftover is not counted in full once an hour."""
    _left_pending(rig, monkeypatch, per_day=6)  # 18 orders, 3 a run: 15 left at the warning
    _age_pending(db_url, rig, hours=3)
    caplog.set_level(logging.INFO)
    monkeypatch.setattr(move_budget, "ORDERS_LEFT_CAP", 5)

    warned = _run_once(rig, caplog)

    assert len(warned) == 1 and "at least 5 orders left to re-count" in warned[0]


def test_each_location_checks_the_shutdown_before_it_counts_orders(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """#412, #429: with `stop` already set, `warn_if_stale` itself (not only the job's loop over
    tenants) logs no warning and counts no orders for a stale move."""
    _left_pending(rig, monkeypatch, per_day=6)
    _age_pending(db_url, rig, hours=5)
    caplog.set_level(logging.INFO)
    counted: list[UUID] = []
    real = cutover_drain.orders_left

    def spy(conn: Any, tenant: UUID, location: UUID, *args: Any, **kwargs: Any) -> int:
        counted.append(location)
        return real(conn, tenant, location, *args, **kwargs)

    monkeypatch.setattr(cutover_drain, "orders_left", spy)
    caplog.clear()

    stop = threading.Event()
    stop.set()
    move_budget.warn_if_stale(rig.conn, rig.tenant, None, dt.timedelta(hours=2), stop)

    assert counted == [] and not [r for r in caplog.records if r.levelno == logging.WARNING]
    # the same call without a shutdown does warn, so the spy and the setup are not what is silent
    move_budget.warn_if_stale(rig.conn, rig.tenant, None, dt.timedelta(hours=2), threading.Event())
    assert len(counted) == 1
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == 1


def test_a_tenant_that_fails_every_run_still_gets_the_warning(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """#405: the warning is not skipped for a tenant whose own turn raised."""
    _left_pending(rig, monkeypatch, per_day=6)
    _age_pending(db_url, rig, hours=5)
    caplog.set_level(logging.INFO)

    def broken(conn: Any, tenant: UUID, *args: Any) -> reproject_job.TenantHeal:
        raise psycopg.errors.QueryCanceled("statement timeout")

    monkeypatch.setattr(reproject_job, "_heal_tenant", broken)

    warnings = _run_once(rig, caplog)

    assert any("pending for 5 hours" in w for w in warnings)


def test_the_budget_and_the_warning_settings_are_checked(rig: Rig) -> None:
    with pytest.raises(ValueError, match="move_budget_s"):
        reproject_job.heal(rig.conn, only=[rig.tenant], move_budget_s=-1)
    with pytest.raises(ValueError, match="warn_after"):
        reproject_job.heal(rig.conn, only=[rig.tenant], warn_after=dt.timedelta(0))


def test_the_default_budget_and_warning_threshold() -> None:
    assert move_budget.MOVE_BUDGET_S == 300.0
    assert dt.timedelta(hours=6) == move_budget.WARN_AFTER
