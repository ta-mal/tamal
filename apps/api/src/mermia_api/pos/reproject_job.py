"""TM-313: the hourly job that heals the POS sales facts without a person running Python.

A push projects only the orders it changed, and a device never sends a stored order again, so a
fact refused once, a line whose menu item is added later or an order dated tomorrow stays out of
the reports until something re-projects it. This job does, for every tenant:

- First it carries on the re-count of any move of a location's Tamal start date that a crash, a
  failed chunk or a busy cut-over lock left pending (`cutover_drain`, TM-314), in the same short
  chunks, at most `max_move_chunks` a location per run (#393: one huge move must not hold up
  every other tenant's run); those orders are listed as `cut-over pending` until then, and the
  readers count their days as missing. After every tenant's turn the run spends up to
  `MOVE_BUDGET_S` more on the moves still pending (#399, `move_budget`), and logs a WARNING for a
  move pending for more than `WARN_AFTER` (by its row's age, #405), with its orders left.
- It reads the reconcile (`sales_reproject.gaps`) and keeps the rows a re-project can change:
  `refused`, `out_of_window`, `out_of_bounds`, `unknown_item`, `missing` and `stale`. It leaves
  `before cut-over` (the location's SR data counts that day; a location with no date would
  otherwise re-project every order every hour), `held: ...` (only a person's clearance changes
  those), `merged_away` (information, acknowledged by a person, TM-338) and `payments_differ`
  (only a change of the order, which its push re-projects, makes the money add up).
- It re-projects every order of their location-days, at most `max_location_days` a tenant per
  run (default 24, so a backlog drains over the next hours and no run grows with it): first the
  location-days it has not tried yet, newest first, then those it tried and that are still
  listed, the one tried longest ago first (`Tried`, #351), so a day that never heals cannot keep
  an older one out.
- A location-day goes in chunks, one transaction each (#352): a transaction holds the location's
  sync lock (its pushes wait for it), so it commits after `Chunk.orders` orders or once it has
  held the lock for `Chunk.seconds` (0.25 s), whichever comes first (it stops before an order that
  would pass it), well under a push's 10 s lock wait. A chunk lists and re-projects its orders
  `LIST_ORDERS` a call and takes the sync lock once (#373). Each chunk first tries the location's
  cut-over lock (TM-316): when a date change or an SR apply of the location holds it, the rest of
  the day waits for the next run (`busy`). A chunk that fails (e.g. a push holds the sync lock
  past `LOCK_TIMEOUT`) is logged with its SQLSTATE and the rest of the day is retried next run;
  the chunks before it stay committed.
- Idempotent: a re-project writes only what differs, and a healed row is no longer listed, so a
  run that finds nothing to heal writes nothing, and a day cut off between chunks is finished by
  the next run without writing the done orders again.
- Observable: one INFO line a tenant and one summary line, counts only (no order, person or
  amount), with the longest the run held a sync lock. A `refused`, `missing` or `stale` row
  that stays after the run, on an order unchanged for over a day (`pos_order.updated_at`), is
  counted as `stuck` and logged at ERROR.

Entry points: `heal(conn)` on an open service-role connection with no transaction open, and
`run_job(db_url)`, the scheduled run (`mermia_api.hourly`), on its own connection as
service_role, one run at a time (a session advisory lock: it needs a direct or session-mode URL,
not the transaction pooler). Both end after the chunk in progress once their stop event is set
(the service shuts down, #355). CLI, exit 0 done or skipped, 1 a tenant failed, 2 bad
arguments:

    uv run python -m mermia_api.pos.reproject_job [--today YYYY-MM-DD]
"""

from __future__ import annotations

import argparse
import datetime as dt
import logging
import sys
import threading
import time
from collections.abc import Callable, Collection, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from typing import Literal
from uuid import UUID

import psycopg

from mermia_api.admin.cli import db_label
from mermia_api.confirm.backfill import failure_reason
from mermia_api.costing.nightly import ServiceRoleError, become_service_role
from mermia_api.pos import move_budget, sales_reproject
from mermia_api.pos.move_budget import MOVE_BUDGET_S, WARN_AFTER
from mermia_api.pos.reproject_chunk import LIST_ORDERS as LIST_ORDERS
from mermia_api.pos.reproject_chunk import Chunk as Chunk
from mermia_api.pos.reproject_chunk import run_chunk, try_cutover_lock
from mermia_api.pos.sales_reproject import BEFORE_CUTOVER, Conn, Gap
from mermia_contracts import envvars

MAX_LOCATION_DAYS = 24
"""Location-days a tenant re-projects per run: one day of one location's orders each."""
MOVE_CHUNKS = 40
"""Chunks of a pending start-date re-count a location gets per run (#393): each holds the sync
lock about `Chunk.seconds`, so about 10 s of re-count a location an hour (some 4,000 orders
locally, fewer in the cloud). A move the back office started is re-counted right after its
request; the job only carries on what that left."""
CUTOVER_PENDING = "cut-over pending"
"""An order on a day a move of the location's start date has not re-counted yet (TM-314): the
run drains those first (`cutover_drain`), not by location-day."""
LEFT_FOR_OTHERS = frozenset({BEFORE_CUTOVER, "merged_away", "payments_differ", CUTOVER_PENDING})
"""Reasons a re-project cannot change (with every `held: ...`): a date, a person or the order;
and the re-count of a moved date, which `cutover_drain` does."""
HELD = "held: "
ALERTED = frozenset({"refused", "missing", "stale"})
"""Reasons that are a fault when they stay: the facts should have been written."""
STUCK_AFTER = "1 day"
JOB_LOCK_KEY = "tamal:pos_sales_reproject"
EXIT_OK, EXIT_FAILED, EXIT_USAGE = 0, 1, 2

log = logging.getLogger(__name__)

Day = tuple[UUID, dt.date]  # (location, business date)
Outcome = Literal["done", "busy", "stopped", "failed"]


class Tried:
    """The scheduled job's memory between runs (#351): the run each listed location-day was last
    tried in. In memory only: after a restart the first run is newest first again, and each
    process (a second worker, a second instance) keeps its own."""

    def __init__(self) -> None:
        self.runs = 0
        self._last: dict[tuple[UUID, UUID, dt.date], int] = {}

    def order(self, tenant: UUID, days: Collection[Day]) -> list[Day]:
        """Not tried yet first, newest first; then tried, the one tried longest ago first. Forgets
        the tenant's location-days that are no longer listed."""
        for key in [k for k in self._last if k[0] == tenant and (k[1], k[2]) not in days]:
            del self._last[key]
        newest = sorted(days, key=lambda d: (d[1], d[0]), reverse=True)
        return sorted(newest, key=lambda d: self._last.get((tenant, d[0], d[1]), 0))

    def mark(self, tenant: UUID, day: Day) -> None:
        self._last[(tenant, day[0], day[1])] = self.runs


@dataclass(frozen=True, slots=True)
class TenantHeal:
    location_days: int  # re-projected whole, in chunks of one transaction each
    healed: int  # listed rows whose facts are whole after the run
    stayed: int  # rows a re-project can change that are still listed after the run
    skipped: int  # rows left for a person, a date or the order's next change
    busy: int  # location-days stopped: a date change or an SR apply held the cut-over lock
    deferred: int  # location-days past this run's cap or cut off by a shutdown: next runs
    failed: int  # location-days a chunk of which failed (logged, the rest retried next run)
    stuck: int  # refused, missing or stale rows on orders unchanged for over a day
    longest_hold_s: float = 0.0  # the longest one transaction held a location's sync lock
    stopped: bool = False  # a shutdown cut this tenant short (#370)
    moves_done: int = 0  # locations whose re-count after a start date move finished (TM-314)
    moves_left: int = 0  # locations whose re-count is still pending (busy, failed, stopped, cap)
    moves_unfit: frozenset[UUID] = frozenset()  # of those, busy or failed in this tenant's turn


@dataclass(frozen=True, slots=True)
class HealResult:
    tenants: dict[UUID, TenantHeal]
    failed: dict[UUID, str]  # tenants that could not be read: SQLSTATE and class only
    stopped: bool = False  # a shutdown cut the run short: location-days or tenants left (#370)

    def total(self, field: str) -> int:
        return sum(int(getattr(run, field)) for run in self.tenants.values())

    def longest_hold_s(self) -> float:
        return max((run.longest_hold_s for run in self.tenants.values()), default=0.0)


def heals(reason: str) -> bool:
    """Whether a re-project can change a reconcile row with this reason."""
    return reason not in LEFT_FOR_OTHERS and not reason.startswith(HELD)


def heal(
    conn: Conn,
    *,
    only: Collection[UUID] | None = None,
    today: dt.date | None = None,
    max_location_days: int = MAX_LOCATION_DAYS,
    chunk: Chunk | None = None,
    tried: Tried | None = None,
    stop: threading.Event | None = None,
    max_move_chunks: int = MOVE_CHUNKS,
    move_budget_s: float = MOVE_BUDGET_S,
    warn_after: dt.timedelta = WARN_AFTER,
    move_clock: Callable[[], float] = time.monotonic,
) -> HealResult:
    """Heal every tenant's facts (`only` narrows the tenants). `today` replaces every location's
    business today (`app.today`), as in tests or a rerun. `tried` is the memory of earlier runs
    (none: newest first). `max_move_chunks` caps each location's share of a pending start-date
    re-count this run; after every tenant's turn the run keeps re-counting the moves still
    pending for `move_budget_s` seconds on `move_clock` (0: no; #399), and a WARNING is logged
    for a move pending for more than `warn_after` (every tenant, a failed one too, #405). Once
    `stop` is set (the service shuts down), the run ends after the chunk in progress: the
    location-day it cut off and the rest count as deferred, and the tenants not reached are left
    out of the result."""
    chunk = Chunk() if chunk is None else chunk
    if max_location_days < 1 or chunk.orders < 1 or not chunk.seconds > 0:
        raise ValueError("max_location_days and chunk.orders must be at least 1, seconds over 0")
    if max_move_chunks < 1:
        raise ValueError("max_move_chunks must be at least 1")
    if move_budget_s < 0 or warn_after <= dt.timedelta(0):
        raise ValueError("move_budget_s cannot be negative and warn_after must be over 0")
    tried = Tried() if tried is None else tried
    tried.runs += 1
    tenants: dict[UUID, TenantHeal] = {}
    failed: dict[UUID, str] = {}
    stopped = False
    for tenant in _tenants(conn, only):
        if stop is not None and stop.is_set():
            stopped = True  # the tenants from here on are left out of the result
            break
        try:
            tenants[tenant] = _heal_tenant(
                conn, tenant, today, max_location_days, chunk, tried, stop, max_move_chunks
            )
        except Exception as error:  # one tenant's failure must not stop the others
            if conn.broken or conn.closed:
                raise
            failed[tenant] = failure_reason(error)
            log.error("pos sales re-project failed for tenant %s: %s", tenant, failed[tenant])
    spent: dict[UUID, move_budget.Spent] = {}
    if move_budget_s > 0 and tenants:  # #399: every tenant has had its turn; the rest is moves'
        try:
            spent = move_budget.spend(
                conn, list(tenants), today=today, chunk=chunk, stop=stop,
                move_chunks=max_move_chunks, budget_s=move_budget_s, clock=move_clock,
                skip={t: run.moves_unfit for t, run in tenants.items()},
            )  # fmt: skip
        except Exception as error:  # the tenants' own results still count
            if conn.broken or conn.closed:
                raise
            log.error("pos sales re-project: moves budget failed: %s", failure_reason(error))
    for t, s in spent.items():
        run = tenants[t]
        tenants[t] = replace(
            run, moves_done=run.moves_done + s.done, moves_left=s.left,
            longest_hold_s=max(run.longest_hold_s, s.longest_hold_s),
            stopped=run.stopped or s.stopped,
        )  # fmt: skip
    for tenant in [*tenants, *failed]:  # a tenant whose own turn failed is covered too (#405)
        if stop is not None and stop.is_set():  # a shutdown: no more warnings (#412)
            break
        try:
            move_budget.warn_if_stale(conn, tenant, today, warn_after, stop)
        except psycopg.Error:
            if conn.broken or conn.closed:
                raise
            log.warning("pos sales re-project: tenant %s: pending moves not checked", tenant)
    return HealResult(
        tenants=tenants, failed=failed, stopped=stopped or any(t.stopped for t in tenants.values())
    )


def _heal_tenant(
    conn: Conn,
    tenant: UUID,
    today: dt.date | None,
    cap: int,
    chunk: Chunk,
    tried: Tried,
    stop: threading.Event | None,
    move_chunks: int = MOVE_CHUNKS,
) -> TenantHeal:
    moves_done, moves_left, longest, cut_short, unfit = move_budget.finish_moves(
        conn, tenant, today, chunk, stop, move_chunks
    )
    with _transaction(conn, today):  # the list reads under the same date as the re-project
        listed = sales_reproject.gaps_in(conn, tenant)
    days: dict[Day, list[Gap]] = {}
    for row in listed:
        if heals(row.reason):
            days.setdefault((row.location_id, row.business_date), []).append(row)
    skipped = len(listed) - sum(len(rows) for rows in days.values())
    order = tried.order(tenant, days)
    reached = min(cap, len(order))  # location-days this run gets to; the rest are deferred
    still: dict[UUID, str] = {}
    done = healed = busy = failed = cut = 0
    for n, (location, day) in enumerate(order[:cap]):
        if stop is not None and stop.is_set():  # the service shuts down: the rest wait (#355)
            reached = n
            cut_short = True
            break
        rows = days[(location, day)]
        tried.mark(tenant, (location, day))
        again = frozenset(g.order_id for g in rows if g.reason == "refused")  # #369
        outcome, held = _heal_day(conn, tenant, location, day, today, chunk, stop, again)
        longest = max(longest, held)
        done += outcome == "done"
        busy += outcome == "busy"
        failed += outcome == "failed"
        cut += outcome == "stopped"  # cut off between chunks: deferred, the next loop ends
        after = _listed_after(conn, tenant, location, day, today)
        if after is None:  # unknown: the rows count as they were listed
            still.update({g.order_id: g.reason for g in rows})
            continue
        for g in rows:
            now = after.get(g.order_id)
            if now is None:
                healed += 1
            elif heals(now):
                still[g.order_id] = now
            else:  # now waits for a date, a person or the order (e.g. the date moved meanwhile)
                skipped += 1
    still.update({g.order_id: g.reason for d in order[reached:] for g in days[d]})
    stuck = _stuck(conn, tenant, today, [o for o, why in still.items() if why in ALERTED])
    run = TenantHeal(
        location_days=done,
        healed=healed,
        stayed=len(still),
        skipped=skipped,
        busy=busy,
        deferred=len(order) - reached + cut,
        failed=failed,
        stuck=stuck,
        longest_hold_s=longest,
        stopped=cut_short or cut > 0,
        moves_done=moves_done,
        moves_left=moves_left,
        moves_unfit=unfit,
    )
    log.info(
        "pos sales re-project: tenant %s, %d location-days (%d deferred, %d busy, %d failed),"
        " %d healed, %d stayed, %d left for a person or a date, %d start date moves re-counted"
        " (%d left), longest lock hold %.2fs",
        tenant, run.location_days, run.deferred, run.busy, run.failed, run.healed, run.stayed,
        run.skipped, run.moves_done, run.moves_left, run.longest_hold_s,
    )  # fmt: skip
    if stuck:
        log.error(
            "pos sales re-project: tenant %s has %d refused or missing sales facts on orders"
            " unchanged for over a day; see the reconcile (sales_reproject.gaps)",
            tenant, stuck,
        )  # fmt: skip
    return run


def _tenants(conn: Conn, only: Collection[UUID] | None) -> list[UUID]:
    ids = None if only is None else list(only)
    with _transaction(conn, None):
        rows = conn.execute(
            "select id from public.tenant where %s::uuid[] is null or id = any(%s::uuid[])"
            " order by created_at, id",
            (ids, ids),
        ).fetchall()
    return [UUID(str(r[0])) for r in rows]


def _heal_day(
    conn: Conn,
    tenant: UUID,
    location: UUID,
    day: dt.date,
    today: dt.date | None,
    chunk: Chunk,
    stop: threading.Event | None,
    known_refused: frozenset[UUID] = frozenset(),
) -> tuple[Outcome, float]:
    """Re-projects every stored order of one location-day, a chunk a transaction (#352).
    `known_refused` are the orders the reconcile listed as `refused` before this run: when the
    database refuses them again the line is INFO, not ERROR (#369). Answers
    `done`, `busy` (a date change or an SR apply holds the cut-over lock: the rest of the day
    waits for the next run), `stopped` (`stop` was set: the service shuts down, #355, and the
    rest of the day waits) or `failed` (logged), and the longest a chunk held the sync lock.
    The chunks committed before a `busy`, `stopped` or `failed` stay: each order's re-project is
    whole."""
    longest = 0.0
    try:
        # no lock here: an order a push adds meanwhile was projected by that push
        with _transaction(conn, today):
            ids = _orders_of(conn, tenant, location, day)
        at = 0
        while at < len(ids):
            if at and stop is not None and stop.is_set():  # between chunks, never inside one
                return "stopped", longest
            began: float | None = None
            try:
                with _transaction(conn, today):
                    if not _try_cutover_lock(conn, tenant, location):
                        return "busy", longest
                    began = chunk.clock()  # the first re-project takes the sync lock
                    done, _ = run_chunk(  # INFO: held orders, hourly
                        conn,
                        tenant,
                        ids[at:],
                        chunk,
                        began,
                        held_level=logging.INFO,
                        known_refused=known_refused,
                    )
                    at += done
            finally:  # a chunk that fails counts too (#372): the commit or rollback let pushes in
                if began is not None:
                    longest = max(longest, chunk.clock() - began)
    except Exception as error:  # one bad location-day must not block the tenant's others
        if conn.broken or conn.closed:
            raise
        # database errors are often transient: WARNING; a Python error is a bug: ERROR
        log.log(  # class and SQLSTATE only, never the message
            logging.WARNING if isinstance(error, psycopg.Error) else logging.ERROR,
            "pos sales re-project: tenant %s, location %s, day %s failed: %s",
            tenant, location, day, failure_reason(error),
        )  # fmt: skip
        return "failed", longest
    return "done", longest


def _orders_of(conn: Conn, tenant: UUID, location: UUID, day: dt.date) -> list[UUID]:
    """The location-day's stored orders, in the order a re-project of the day takes them."""
    rows = conn.execute(
        "select id from public.pos_order"
        " where tenant_id = %s and location_id = %s and business_date = %s order by id",
        (tenant, location, day),
    ).fetchall()
    return [UUID(str(r[0])) for r in rows]


def _listed_after(
    conn: Conn, tenant: UUID, location: UUID, day: dt.date, today: dt.date | None
) -> dict[UUID, str] | None:
    """The location-day's reconcile after its chunks, in a transaction of its own (no lock), or
    None when it cannot be read."""
    try:
        with _transaction(conn, today):
            return _listed(conn, tenant, location, day)
    except psycopg.Error:
        if conn.broken or conn.closed:
            raise
        return None


def _listed(conn: Conn, tenant: UUID, location: UUID, day: dt.date) -> dict[UUID, str]:
    """The reconcile of one location-day as it stands in this transaction, after the re-project
    (`missing` and `stale` are computed there, not returned by the re-project)."""
    rows = conn.execute(
        "select order_id, reason from app.pos_sales_gaps(%s, %s, %s, %s)",
        (tenant, location, day, day),
    ).fetchall()
    return {UUID(str(r[0])): str(r[1]) for r in rows}


def _try_cutover_lock(conn: Conn, tenant: UUID, location: UUID) -> bool:
    return try_cutover_lock(conn, tenant, location)  # a name of its own here: tests spy on it


def _stuck(conn: Conn, tenant: UUID, today: dt.date | None, orders: list[UUID]) -> int:
    if not orders:
        return 0
    with _transaction(conn, today):
        row = conn.execute(
            "select count(*) from public.pos_order where tenant_id = %s and id = any(%s)"
            " and updated_at < now() - %s::interval",
            (tenant, orders, STUCK_AFTER),
        ).fetchone()
    return int(row[0]) if row else 0


@contextmanager
def _transaction(conn: Conn, today: dt.date | None) -> Iterator[None]:
    """`sales_reproject.backend`'s transaction (service_role, its time limits), with `app.today`
    when the caller fixed the date."""
    with sales_reproject.backend(conn):
        if today is not None:
            conn.execute("select set_config('app.today', %s, true)", (today.isoformat(),))
        yield


# --- entry point and CLI ------------------------------------------------------------------------


def run_job(
    db_url: str,
    stop: threading.Event | None = None,
    *,
    today: dt.date | None = None,
    tried: Tried | None = None,
) -> HealResult | None:
    """The scheduled run: every tenant, one run at a time; `tried` is the caller's memory of its
    earlier runs (`mermia_api.hourly` keeps one). None when another run holds the job lock.
    `stop` is the hourly thread's (`heal`'s). Raises ServiceRoleError when the session cannot
    become service_role, and psycopg errors when the database cannot be reached or the
    connection breaks."""
    start = time.perf_counter()
    with psycopg.connect(db_url, autocommit=False) as conn:
        try:
            become_service_role(conn)
        except psycopg.Error as error:
            raise ServiceRoleError(
                f"cannot switch to service_role: {failure_reason(error)}"
            ) from None
        with conn.transaction():
            row = conn.execute(
                "select pg_try_advisory_lock(hashtextextended(%s, 0))", (JOB_LOCK_KEY,)
            ).fetchone()
        if not (row and row[0]):
            log.warning("another pos sales re-project holds the job lock; skipping this run")
            return None
        result = heal(conn, today=today, tried=tried, stop=stop)
    log.info(
        "pos sales re-project on %s: %d tenants (%d failed), %d location-days, %d healed,"
        " %d stayed, %d stuck, %d busy, %d deferred, %d failed days, longest lock hold %.2fs,"
        " %.1fs%s",
        db_label(db_url), len(result.tenants), len(result.failed),
        result.total("location_days"), result.total("healed"), result.total("stayed"),
        result.total("stuck"), result.total("busy"), result.total("deferred"),
        result.total("failed"), result.longest_hold_s(), time.perf_counter() - start,
        ", stopped early (shutdown)" if result.stopped else "",
    )  # fmt: skip
    return result


def _date(value: str) -> dt.date:
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError(f"not a YYYY-MM-DD date: {value!r}") from None


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m mermia_api.pos.reproject_job",
        description="Re-projects the POS sales facts a re-project can heal, for every tenant. "
        "TAMAL_DB_URL must be a direct or session-mode URL, not the pooler on port 6543.",
    )
    parser.add_argument("--today", type=_date, help="treat this date as every location's today")
    args = parser.parse_args(argv)
    db_url = envvars.read("DB_URL")
    if not db_url:
        print("set TAMAL_DB_URL", file=sys.stderr)
        return EXIT_USAGE
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        result = run_job(db_url, today=args.today)
    except ServiceRoleError as error:
        print(error, file=sys.stderr)
        return EXIT_FAILED
    return EXIT_FAILED if result is not None and result.failed else EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main())
