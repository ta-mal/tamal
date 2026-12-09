"""#393, #399: how the hourly job carries on the re-count after a move of a location's start date.

`reproject_job` re-counts the pending moves in two steps (the re-count itself is `cutover_drain`):

1. `finish_moves`, first in each tenant's turn: at most `max_chunks` chunks a location, so one
   huge move cannot hold up the other tenants (#393, fairness).
2. `spend`, once every tenant has had its turn: round after round of the same capped drains over
   the locations still pending, until the run's whole-run time budget (`MOVE_BUDGET_S`) is spent
   (#399): a leftover of 100,000 orders no longer takes days of hourly runs. A drain still stops
   after about 0.25 s of the sync lock a chunk, so a push waits no longer than before. A location
   that is busy (a date change or an SR apply holds its lock) or whose chunk failed, in step 1 or
   in step 2, is not tried again in the same run (#404).

`warn_if_stale` logs a WARNING, every run, for a move whose pending row is older than
`WARN_AFTER` (its own `created_at`, so a restart does not reset it and a tenant whose turn fails
every run is covered, #405), with the orders left (counts only), because nothing else tells
anyone: the readers count those days as missing and an SR upload for them is refused until the
re-count is done.
"""

from __future__ import annotations

import datetime as dt
import logging
import threading
import time
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass
from uuid import UUID

import psycopg

from mermia_api.pos import cutover_drain, sales_reproject
from mermia_api.pos.reproject_chunk import Chunk
from mermia_api.pos.sales_reproject import Conn

MOVE_BUDGET_S = 300.0
"""Seconds a run spends on pending moves after every tenant's turn (a drain in progress, about
10 s, may pass it): 100,000 orders at 5 to 20 ms each is about 8 to 33 minutes of lock time, so a
huge leftover is done in a few runs. 0 turns the second step off."""
WARN_AFTER = dt.timedelta(hours=6)
"""How long a location's move may stay pending before the job logs a WARNING each run (proposed:
six hourly runs)."""

ORDERS_LEFT_CAP = 10_000
"""Most orders a warning counts per location (#412): a bigger leftover reads 'at least 10000'."""

log = logging.getLogger(__name__)


def finish_moves(
    conn: Conn,
    tenant: UUID,
    today: dt.date | None,
    chunk: Chunk,
    stop: threading.Event | None,
    move_chunks: int,
) -> tuple[int, int, float, bool, frozenset[UUID]]:
    """Re-counts the days a move of a location's start date left pending (TM-314: a crash, a
    failed chunk or a busy cut-over lock), before the reconcile is read, at most `move_chunks`
    chunks a location (#393; the rest counts as left and waits for `spend` or the next run).
    Answers the locations finished and left, the longest lock hold, whether a shutdown cut it
    short and the locations that were busy or failed (#404: `spend` leaves them to the next run)."""
    done = left = 0
    longest = 0.0
    unfit: set[UUID] = set()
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
        if drained.outcome in ("busy", "failed"):
            unfit.add(location)
    return done, left, longest, stop is not None and stop.is_set() and left > 0, frozenset(unfit)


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
    skip: Mapping[UUID, Collection[UUID]] | None = None,
) -> dict[UUID, Spent]:
    """Step 2: re-counts the tenants' pending locations in rounds of `move_chunks` chunks each,
    until none is left, `budget_s` seconds have passed on `clock` (checked before each drain), or
    `stop` is set (the locations left then count as cut short). `skip` are each tenant's
    locations that were busy or failed in its own turn (#404): they count as left, not retried."""
    skip = skip or {}
    pending = [
        (tenant, location)
        for tenant in tenants
        for location in cutover_drain.pending_locations(conn, tenant, today)
    ]
    waiting = [(t, loc) for t, loc in pending if loc not in skip.get(t, ())]
    left = {tenant: sum(t == tenant for t, _ in pending) for tenant in tenants}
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


def age_text(seconds: float) -> str:
    """The age of a pending move for the log: hours from one hour on, else whole minutes, and
    'less than a minute' under 60 s (#412: a `warn_after` under an hour must not read '0 hours';
    #429: nor '1 minutes' or '0 minutes')."""
    if seconds < 60:
        return "less than a minute"
    if seconds < 3600:
        minutes = int(seconds // 60)
        return "1 minute" if minutes == 1 else f"{minutes} minutes"
    hours = int(seconds // 3600)
    return f"{hours} hour" if hours == 1 else f"{hours} hours"


def warn_if_stale(
    conn: Conn,
    tenant: UUID,
    today: dt.date | None,
    warn_after: dt.timedelta = WARN_AFTER,
    stop: threading.Event | None = None,
) -> None:
    """Logs a WARNING for each of the tenant's locations whose move has been pending for more
    than `warn_after`, by the row's own `created_at` (#405: it survives a restart and does not
    depend on the tenant's turn having worked). Once `stop` is set it logs and counts no more
    (#412: a shutdown is not held up by the warnings)."""
    with sales_reproject.backend(conn):
        rows = conn.execute(
            "select location_id, extract(epoch from now() - created_at)"
            " from public.pos_sales_cutover_pending"
            " where tenant_id = %s and created_at < now() - %s order by created_at",
            (tenant, warn_after),
        ).fetchall()
    stale = {UUID(str(r[0])): float(r[1]) for r in rows}
    if not stale:
        return
    for location in cutover_drain.pending_locations(conn, tenant, today):
        if stop is not None and stop.is_set():
            return
        if location in stale:
            _warn(conn, tenant, location, age_text(stale[location]), today)


def _warn(conn: Conn, tenant: UUID, location: UUID, age: str, today: dt.date | None) -> None:
    try:
        count = cutover_drain.orders_left(conn, tenant, location, today, cap=ORDERS_LEFT_CAP)
        left = f"at least {count}" if count >= ORDERS_LEFT_CAP else str(count)
    except psycopg.Error:
        if conn.broken or conn.closed:
            raise
        left = "an unknown number of"
    log.warning(  # counts only: no order, person or amount
        "pos sales re-project: tenant %s, location %s: a start date move has stayed pending"
        " for %s, %s orders left to re-count; its days count as missing in the"
        " sales readers and SR uploads for them are refused until it is done",
        tenant, location, age, left,
    )  # fmt: skip
