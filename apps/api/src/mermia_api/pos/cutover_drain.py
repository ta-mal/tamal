"""TM-314: the re-count after a move of a location's Tamal start date, in short chunks.

`app.pos_sales_set_cutover` commits the new date with its audit row and leaves the days it moved
in `public.pos_sales_cutover_pending` (one row per location: the days, and the last order
re-counted). `drain` re-counts them: one chunk per transaction (`reproject_chunk`), each

1. tries the location's cut-over lock (a date change, an SR apply or another re-count of the
   location holds it: `busy`, and the row waits for the next call);
2. lists the next orders after the row's cursor, in business date and id order;
3. re-projects them under the sync lock, for at most about `Chunk.seconds`;
4. moves the cursor to the last order done, and deletes the row once no order is left.

So a push of the location waits about a quarter of a second (measured: at most 0.26 s) for a
move of any size, and at any moment the days before the cursor's are all on the new date, the
days after it all on the old one; the sales readers count no day of the row until it is gone.
Every chunk is whole and a re-project writes only what differs, so a crash, a failed
chunk or a shutdown leaves the row for the next call: `sales_approvals.finish_cutover`, or the
hourly job (`reproject_job`), which re-counts every pending row first, at most
`reproject_job.MOVE_CHUNKS` chunks a location per run (#393: `max_chunks`).
"""

from __future__ import annotations

import datetime as dt
import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Literal
from uuid import UUID

import psycopg

from mermia_api.confirm.backfill import failure_reason
from mermia_api.pos import sales_reproject
from mermia_api.pos.reproject_chunk import Chunk, run_chunk, try_cutover_lock
from mermia_api.pos.sales_reproject import Conn

log = logging.getLogger(__name__)

Outcome = Literal["done", "busy", "stopped", "failed", "deferred"]


@dataclass(frozen=True, slots=True)
class Drained:
    outcome: Outcome
    """`done` (nothing left: the row is gone, or there was none), `busy` (another holder of the
    cut-over lock: the row waits), `stopped` (`stop` was set between chunks), `failed` (a chunk
    failed and was rolled back; logged) or `deferred` (`max_chunks` chunks committed and more is
    left: the row waits for the next call, #393)."""
    orders: int
    """Orders re-counted by the chunks that committed."""
    chunks: int
    longest_hold_s: float
    """The longest one chunk held the location's sync lock (a failed one included)."""
    held: dict[UUID, str] = field(default_factory=dict)
    """Orders whose facts still have a gap after their re-count, with its reason."""


def drain(
    conn: Conn,
    tenant: UUID,
    location: UUID,
    *,
    chunk: Chunk | None = None,
    today: dt.date | None = None,
    stop: threading.Event | None = None,
    held_level: int = logging.WARNING,
    max_chunks: int | None = None,
) -> Drained:
    """Re-counts the location's pending days until none is left, a chunk at a time, or until
    `max_chunks` chunks have committed (`deferred`; None: no cap). The connection must be idle
    (no transaction open); `today` pins `app.today` in each chunk (tests, the hourly job). An error
    in a chunk rolls it back and ends the call (`failed`, logged with its class and SQLSTATE only)
    unless the connection broke, which raises."""
    if max_chunks is not None and max_chunks < 1:
        raise ValueError("max_chunks must be at least 1")
    chunk = Chunk() if chunk is None else chunk
    orders = chunks = 0
    longest = 0.0
    held: dict[UUID, str] = {}

    def result(outcome: Outcome) -> Drained:
        return Drained(outcome, orders, chunks, longest, held)

    while True:
        if chunks and stop is not None and stop.is_set():
            return result("stopped")
        if max_chunks is not None and chunks >= max_chunks:  # the rest waits for the next call
            return result("deferred")
        began: float | None = None
        try:
            with _transaction(conn, today):
                if not try_cutover_lock(conn, tenant, location):
                    return result("busy")
                rows = conn.execute(
                    "select id, business_date from app.pos_sales_pending_orders(%s, %s, %s)",
                    (tenant, location, chunk.orders),
                ).fetchall()
                ids = [UUID(str(r[0])) for r in rows]
                done = 0
                still: dict[UUID, str] = {}
                if ids:
                    began = chunk.clock()  # the first re-project takes the sync lock
                    done, still = run_chunk(conn, tenant, ids, chunk, began, held_level=held_level)
                last = rows[done - 1] if done else (None, None)
                step = conn.execute(
                    "select app.pos_sales_pending_advance(%s, %s, %s, %s)",
                    (tenant, location, last[1], last[0]),
                ).fetchone()
        except Exception as error:  # the date already stands: say so, never undo it with a 500
            if conn.broken or conn.closed:
                raise
            # database errors are often transient: WARNING; a Python error is a bug: ERROR
            log.log(  # class and SQLSTATE only, never the message
                logging.WARNING if isinstance(error, psycopg.Error) else logging.ERROR,
                "pos sales re-count after a start date move: tenant %s, location %s failed: %s",
                tenant, location, failure_reason(error),
            )  # fmt: skip
            return result("failed")
        finally:
            if began is not None:
                longest = max(longest, chunk.clock() - began)
        chunks += 1
        orders += done
        held.update(still)
        if step is None or step[0] != "more":
            return result("done")


def pending_locations(conn: Conn, tenant: UUID, today: dt.date | None = None) -> list[UUID]:
    """The tenant's locations with a re-count left (no lock)."""
    with _transaction(conn, today):
        rows = conn.execute(
            "select * from app.pos_sales_pending_locations(%s)", (tenant,)
        ).fetchall()
    return [UUID(str(r[0])) for r in rows]


def orders_left(
    conn: Conn,
    tenant: UUID,
    location: UUID,
    today: dt.date | None = None,
    cap: int = 2147483647,
) -> int:
    """Orders of the location's pending re-count still to do, counted up to `cap` (a count in
    SQL, no lock)."""
    with _transaction(conn, today):
        row = conn.execute(
            "select count(*) from app.pos_sales_pending_orders(%s, %s, %s)",
            (tenant, location, cap),
        ).fetchone()
    return int(row[0]) if row else 0


@contextmanager
def _transaction(conn: Conn, today: dt.date | None) -> Iterator[None]:
    with sales_reproject.backend(conn):
        if today is not None:
            conn.execute("select set_config('app.today', %s, true)", (today.isoformat(),))
        yield
