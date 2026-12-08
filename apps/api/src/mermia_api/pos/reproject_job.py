"""TM-313: the hourly job that heals the POS sales facts without a person running Python.

A push projects only the orders it changed, and a device never sends a stored order again, so a
fact refused once, a line whose menu item is added later or an order dated tomorrow stays out of
the reports until something re-projects it. This job does, for every tenant:

- It reads the reconcile (`sales_reproject.gaps`) and keeps the rows a re-project can change:
  `refused`, `out_of_window`, `out_of_bounds`, `unknown_item`, `missing` and `stale`. It leaves
  `before cut-over` (the location's SR data counts that day; a location with no date would
  otherwise re-project every order every hour), `held: ...` (only a person's clearance changes
  those), `merged_away` (information, acknowledged by a person, TM-338) and `payments_differ`
  (only a change of the order, which its push re-projects, makes the money add up).
- It re-projects their location-days, newest first, one location-day per transaction, at most
  `max_location_days` a tenant per run (default 24, so a backlog drains over the next hours and
  no run grows with it). Each transaction holds the location's sync lock (its pushes wait, for one
  day of orders) and first tries the location's cut-over lock (TM-316): when a date change or an
  SR apply of the location holds it, the location-day is skipped for this run (`busy`), not
  waited for. A location-day that fails (e.g. a push holds the sync lock past `LOCK_TIMEOUT`) is
  logged with its SQLSTATE and retried next run.
- Idempotent: a re-project writes only what differs, and a healed row is no longer listed, so a
  run that finds nothing to heal writes nothing.
- Observable: one INFO line a tenant and one summary line, counts only (no order, person or
  amount). A `refused`, `missing` or `stale` row that stays after the run, on an order unchanged
  for over a day (`pos_order.updated_at`), is counted as `stuck` and logged at ERROR.

Entry points: `heal(conn)` on an open service-role connection with no transaction open, and
`run_job(db_url)`, the scheduled run (`mermia_api.hourly`), on its own connection as
service_role, one run at a time (a session advisory lock: it needs a direct or session-mode URL,
not the transaction pooler). Both end after the location-day in progress once their stop event is
set (the service shuts down, #355). CLI, exit 0 done or skipped, 1 a tenant failed, 2 bad
arguments:

    uv run python -m mermia_api.pos.reproject_job [--today YYYY-MM-DD]
"""

from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import sys
import threading
import time
from collections.abc import Collection, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from uuid import UUID

import psycopg

from mermia_api.admin.cli import db_label
from mermia_api.confirm.backfill import failure_reason
from mermia_api.costing.nightly import ServiceRoleError, become_service_role
from mermia_api.pos import sales_reproject
from mermia_api.pos.sales_reproject import BEFORE_CUTOVER, Conn, Gap

MAX_LOCATION_DAYS = 24
"""Location-days a tenant re-projects per run: one day of one location's orders each."""
LEFT_FOR_OTHERS = frozenset({BEFORE_CUTOVER, "merged_away", "payments_differ"})
"""Reasons a re-project cannot change (with every `held: ...`): a date, a person or the order."""
HELD = "held: "
ALERTED = frozenset({"refused", "missing", "stale"})
"""Reasons that are a fault when they stay: the facts should have been written."""
STUCK_AFTER = "1 day"
JOB_LOCK_KEY = "tamal:pos_sales_reproject"
EXIT_OK, EXIT_FAILED, EXIT_USAGE = 0, 1, 2

log = logging.getLogger(__name__)

Day = tuple[UUID, dt.date]  # (location, business date)


@dataclass(frozen=True, slots=True)
class TenantHeal:
    location_days: int  # re-projected, one transaction each
    healed: int  # listed rows whose facts are whole after the run
    stayed: int  # rows a re-project can change that are still listed after the run
    skipped: int  # rows left for a person, a date or the order's next change
    busy: int  # location-days skipped: a date change or an SR apply held the cut-over lock
    deferred: int  # location-days past this run's cap, left to the next runs
    failed: int  # location-days whose transaction failed (logged, retried next run)
    stuck: int  # refused, missing or stale rows on orders unchanged for over a day


@dataclass(frozen=True, slots=True)
class HealResult:
    tenants: dict[UUID, TenantHeal]
    failed: dict[UUID, str]  # tenants that could not be read: SQLSTATE and class only

    def total(self, field: str) -> int:
        return sum(int(getattr(run, field)) for run in self.tenants.values())


def heals(reason: str) -> bool:
    """Whether a re-project can change a reconcile row with this reason."""
    return reason not in LEFT_FOR_OTHERS and not reason.startswith(HELD)


def heal(
    conn: Conn,
    *,
    only: Collection[UUID] | None = None,
    today: dt.date | None = None,
    max_location_days: int = MAX_LOCATION_DAYS,
    stop: threading.Event | None = None,
) -> HealResult:
    """Heal every tenant's facts (`only` narrows the tenants). `today` replaces every location's
    business today (`app.today`), as in tests or a rerun. Once `stop` is set (the service shuts
    down), the run ends after the location-day in progress: the rest count as deferred, and the
    tenants not reached are left out of the result."""
    if max_location_days < 1:
        raise ValueError("max_location_days must be at least 1")
    tenants: dict[UUID, TenantHeal] = {}
    failed: dict[UUID, str] = {}
    for tenant in _tenants(conn, only):
        if stop is not None and stop.is_set():
            break
        try:
            tenants[tenant] = _heal_tenant(conn, tenant, today, max_location_days, stop)
        except Exception as error:  # one tenant's failure must not stop the others
            if conn.broken or conn.closed:
                raise
            failed[tenant] = failure_reason(error)
            log.error("pos sales re-project failed for tenant %s: %s", tenant, failed[tenant])
    return HealResult(tenants=tenants, failed=failed)


def _heal_tenant(
    conn: Conn, tenant: UUID, today: dt.date | None, cap: int, stop: threading.Event | None
) -> TenantHeal:
    with _transaction(conn, today):  # the list reads under the same date as the re-project
        listed = sales_reproject.gaps_in(conn, tenant)
    days: dict[Day, list[Gap]] = {}
    for row in listed:
        if heals(row.reason):
            days.setdefault((row.location_id, row.business_date), []).append(row)
    skipped = len(listed) - sum(len(rows) for rows in days.values())
    # TODO: #351 newest first plus the cap can starve older days that never heal; rotate.
    order = sorted(days, key=lambda d: (d[1], d[0]), reverse=True)  # newest first
    reached = min(cap, len(order))  # location-days this run gets to; the rest are deferred
    still: dict[UUID, str] = {}
    done = healed = busy = failed = 0
    for n, (location, day) in enumerate(order[:cap]):
        if stop is not None and stop.is_set():  # the service shuts down: the rest wait (#355)
            reached = n
            break
        rows = days[(location, day)]
        try:
            # TODO: #352 no time limit on this hold of the sync lock; cap orders per transaction.
            with _transaction(conn, today):
                if not _try_cutover_lock(conn, tenant, location):
                    busy += 1
                    still.update({g.order_id: g.reason for g in rows})
                    continue
                sales_reproject.reproject_in(
                    conn, tenant, location_id=location, days=(day, day), held_level=logging.INFO
                )
                after = _listed(conn, tenant, location, day)
        except Exception as error:  # one bad location-day must not block the tenant's others
            if conn.broken or conn.closed:
                raise
            failed += 1
            still.update({g.order_id: g.reason for g in rows})
            # database errors are often transient: WARNING; a Python error is a bug: ERROR
            log.log(  # class and SQLSTATE only, never the message
                logging.WARNING if isinstance(error, psycopg.Error) else logging.ERROR,
                "pos sales re-project: tenant %s, location %s, day %s failed: %s",
                tenant, location, day, failure_reason(error),
            )  # fmt: skip
            continue
        done += 1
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
        deferred=len(order) - reached,
        failed=failed,
        stuck=stuck,
    )
    log.info(
        "pos sales re-project: tenant %s, %d location-days (%d deferred, %d busy, %d failed),"
        " %d healed, %d stayed, %d left for a person or a date",
        tenant, run.location_days, run.deferred, run.busy, run.failed, run.healed, run.stayed,
        run.skipped,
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


def _listed(conn: Conn, tenant: UUID, location: UUID, day: dt.date) -> dict[UUID, str]:
    """The reconcile of one location-day as it stands in this transaction, after the re-project
    (`missing` and `stale` are computed there, not returned by the re-project)."""
    rows = conn.execute(
        "select order_id, reason from app.pos_sales_gaps(%s, %s, %s, %s)",
        (tenant, location, day, day),
    ).fetchall()
    return {UUID(str(r[0])): str(r[1]) for r in rows}


def _try_cutover_lock(conn: Conn, tenant: UUID, location: UUID) -> bool:
    row = conn.execute(
        "select app.pos_sales_try_cutover_lock(%s, %s)", (tenant, location)
    ).fetchone()
    return bool(row and row[0])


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
    db_url: str, stop: threading.Event | None = None, *, today: dt.date | None = None
) -> HealResult | None:
    """The scheduled run: every tenant, one run at a time. None when another run holds the job
    lock. `stop` is the hourly thread's (`heal`'s). Raises ServiceRoleError when the session
    cannot become service_role, and psycopg errors when the database cannot be reached or the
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
        result = heal(conn, today=today, stop=stop)
    log.info(
        "pos sales re-project on %s: %d tenants (%d failed), %d location-days, %d healed,"
        " %d stayed, %d stuck, %d busy, %d deferred, %d failed days, %.1fs",
        db_label(db_url), len(result.tenants), len(result.failed),
        result.total("location_days"), result.total("healed"), result.total("stayed"),
        result.total("stuck"), result.total("busy"), result.total("deferred"),
        result.total("failed"), time.perf_counter() - start,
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
        "MERMIA_DB_URL must be a direct or session-mode URL, not the pooler on port 6543.",
    )
    parser.add_argument("--today", type=_date, help="treat this date as every location's today")
    args = parser.parse_args(argv)
    db_url = os.environ.get("MERMIA_DB_URL")
    if not db_url:
        print("set MERMIA_DB_URL", file=sys.stderr)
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
