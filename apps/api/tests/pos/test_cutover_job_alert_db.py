"""#399: the hourly job keeps re-counting a pending start-date move for a whole-run time budget
after every tenant's turn, and warns when a move stays pending for many runs in a row.

The cap of #393 (`max_move_chunks`) is for fairness; the budget is for total time. A leftover of
100,000 orders is scaled down here to 18 orders in chunks of 3 with a cap of 2 chunks a round.
"""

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

from mermia_api.pos import move_budget, reproject_job
from mermia_api.pos.reproject_job import Chunk, Tried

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


def test_a_move_pending_for_many_runs_is_logged_as_a_warning(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    orders = _left_pending(rig, monkeypatch, per_day=6)  # 18 orders, 3 a run
    tried = Tried()
    caplog.set_level(logging.INFO)

    def run_once() -> list[str]:
        caplog.clear()
        reproject_job.heal(
            rig.conn,
            only=[rig.tenant],
            chunk=SMALL,
            max_move_chunks=1,
            move_budget_s=0,
            tried=tried,
            warn_after_runs=2,
        )
        return [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]

    assert run_once() == [] and run_once() == []  # 2 runs: not yet "more than 2"
    third = run_once()  # 9 of 18 re-counted
    assert len(third) == 1
    assert "pending for 3 runs in a row, 9 orders left" in third[0]
    assert str(rig.tenant) in third[0] and not any(str(o.id) in third[0] for o in orders)
    assert "pending for 4 runs in a row, 6 orders left" in run_once()[0]
    run_once()
    run_once()  # done
    assert _pending(rig) is None
    assert run_once() == []  # nothing pending: no warning, and the memory is cleared
    assert not tried.watch._runs


def test_the_budget_and_the_warning_settings_are_checked(rig: Rig) -> None:
    with pytest.raises(ValueError, match="move_budget_s"):
        reproject_job.heal(rig.conn, only=[rig.tenant], move_budget_s=-1)
    with pytest.raises(ValueError, match="warn_after_runs"):
        reproject_job.heal(rig.conn, only=[rig.tenant], warn_after_runs=0)


def test_the_default_budget_and_warning_threshold() -> None:
    assert move_budget.MOVE_BUDGET_S == 300.0 and move_budget.WARN_AFTER_RUNS == 6
