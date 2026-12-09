"""#393, #399: how the hourly job carries on the re-count after a move of a location's start date.

`reproject_job` re-counts the pending moves in two steps (the re-count itself is `cutover_drain`):

1. `finish_moves`, first in each tenant's turn: at most `max_chunks` chunks a location, so one
   huge move cannot hold up the other tenants (#393, fairness).
2. `spend`, once every tenant has had its turn: round after round of the same capped drains over
   the locations still pending, until the run's whole-run time budget (`MOVE_BUDGET_S`) is spent
   (#399): a leftover of 100,000 orders no longer takes days of hourly runs. A drain still stops
   after about 0.25 s of the sync lock a chunk, so a push waits no longer than before. A location
   that is busy (a date change or an SR apply holds its lock) or whose chunk failed is not tried
   again in the same run.

`MoveWatch` counts, in memory (a restart forgets it), how many runs in a row a location's move
was still pending after both steps, and logs a WARNING from `WARN_AFTER_RUNS` on, with the orders
left (counts only), because nothing else tells anyone: the readers count those days as missing
and an SR upload for them is refused until the re-count is done.
"""

from __future__ import annotations

import datetime as dt
import logging
import threading
import time
from collections.abc import Callable, Collection
from dataclasses import dataclass
from uuid import UUID

import psycopg

from mermia_api.pos import cutover_drain
from mermia_api.pos.reproject_chunk import Chunk
from mermia_api.pos.sales_reproject import Conn

MOVE_BUDGET_S = 300.0
"""Seconds a run spends on pending moves after every tenant's turn (a drain in progress, about
10 s, may pass it): 100,000 orders at 5 to 20 ms each is about 8 to 33 minutes of lock time, so a
huge leftover is done in a few runs. 0 turns the second step off."""
WARN_AFTER_RUNS = 6
"""Runs in a row a location's move may stay pending before the job logs a WARNING (proposed)."""

log = logging.getLogger(__name__)


def finish_moves(
    conn: Conn,
    tenant: UUID,
    today: dt.date | None,
    chunk: Chunk,
    stop: threading.Event | None,
    move_chunks: int,
) -> tuple[int, int, float, bool]:
    """Re-counts the days a move of a location's start date left pending (TM-314: a crash, a
    failed chunk or a busy cut-over lock), before the reconcile is read, at most `move_chunks`
    chunks a location (#393; the rest counts as left and waits for `spend` or the next run).
    Answers the locations finished and left, the longest lock hold and whether a shutdown cut it
    short."""
    done = left = 0
    longest = 0.0
    for location in cutover_drain.pending_locations(conn, tenant, today):
        if stop is not None and stop.is_set():
            left += 1
            continue
        drained = cutover_drain.drain(
            conn,
            tenant,
            location,
            chunk=chunk,
            today=today,
            stop=stop,
            held_level=logging.INFO,
            max_chunks=move_chunks,
        )
        longest = max(longest, drained.longest_hold_s)
        done += drained.outcome == "done"
        left += drained.outcome != "done"
    return done, left, longest, stop is not None and stop.is_set() and left > 0


@dataclass(frozen=True, slots=True)
class Spent:
    """What `spend` did for one tenant."""

    done: int  # locations whose re-count finished in this step
    left: int  # locations still pending after it
    longest_hold_s: float
    stopped: bool  # a shutdown cut it short


def spend(
    conn: Conn,
    tenants: Collection[UUID],
    *,
    today: dt.date | None,
    chunk: Chunk,
    stop: threading.Event | None,
    move_chunks: int,
    budget_s: float,
    clock: Callable[[], float] = time.monotonic,
) -> dict[UUID, Spent]:
    """Step 2: re-counts the tenants' pending locations in rounds of `move_chunks` chunks each,
    until none is left, `budget_s` seconds have passed on `clock` (checked before each drain), or
    `stop` is set (the locations left then count as cut short)."""
    # TODO: #404 skip the locations that were busy or failed in the tenant's own turn
    waiting = [
        (tenant, location)
        for tenant in tenants
        for location in cutover_drain.pending_locations(conn, tenant, today)
    ]
    left = {tenant: sum(t == tenant for t, _ in waiting) for tenant in tenants}
    done = dict.fromkeys(tenants, 0)
    longest = dict.fromkeys(tenants, 0.0)
    cut: set[UUID] = set()
    began = clock()
    while waiting:
        again: list[tuple[UUID, UUID]] = []
        for tenant, location in waiting:
            if stop is not None and stop.is_set():
                cut.add(tenant)
                continue
            if clock() - began >= budget_s:
                continue
            drained = cutover_drain.drain(
                conn,
                tenant,
                location,
                chunk=chunk,
                today=today,
                stop=stop,
                held_level=logging.INFO,
                max_chunks=move_chunks,
            )
            longest[tenant] = max(longest[tenant], drained.longest_hold_s)
            if drained.outcome == "done":
                done[tenant] += 1
                left[tenant] -= 1
            elif drained.outcome == "deferred":
                again.append((tenant, location))  # more is left: the next round
            elif drained.outcome == "stopped":
                cut.add(tenant)
        waiting = again
    return {t: Spent(done[t], left[t], longest[t], t in cut and left[t] > 0) for t in tenants}


class MoveWatch:
    """Runs in a row each location's move has stayed pending (see the module text)."""

    def __init__(self) -> None:
        # TODO: #405 count from pos_sales_cutover_pending.created_at and cover failing tenants
        self._runs: dict[tuple[UUID, UUID], int] = {}

    def after_run(
        self, conn: Conn, tenant: UUID, today: dt.date | None, warn_after: int = WARN_AFTER_RUNS
    ) -> None:
        """Counts this run for the tenant's locations still pending, forgets the others, and
        logs a WARNING for each one pending in more than `warn_after` runs in a row."""
        pending = cutover_drain.pending_locations(conn, tenant, today)
        for key in [k for k in self._runs if k[0] == tenant and k[1] not in pending]:
            del self._runs[key]
        for location in pending:
            runs = self._runs[(tenant, location)] = self._runs.get((tenant, location), 0) + 1
            if runs > warn_after:
                self._warn(conn, tenant, location, runs, today)

    def _warn(
        self, conn: Conn, tenant: UUID, location: UUID, runs: int, today: dt.date | None
    ) -> None:
        try:
            left = str(cutover_drain.orders_left(conn, tenant, location, today))
        except psycopg.Error:
            if conn.broken or conn.closed:
                raise
            left = "an unknown number of"
        log.warning(  # counts only: no order, person or amount
            "pos sales re-project: tenant %s, location %s: a start date move has stayed pending"
            " for %d runs in a row, %s orders left to re-count; its days count as missing in the"
            " sales readers and SR uploads for them are refused until it is done",
            tenant, location, runs, left,
        )  # fmt: skip
