"""#352, #373, #375: one chunk of a re-project, shared by the hourly job (`reproject_job`) and the
re-count after a move of a location's Tamal start date (`cutover_drain`, TM-314).

A chunk is one transaction that re-projects a run of stored orders of one location. It holds the
location's sync lock from its first re-project to its commit (pushes of the location wait for
it), so it commits after `Chunk.orders` orders or before the next step would take it past
`Chunk.seconds`, whichever comes first. It lists and re-projects its orders `LIST_ORDERS` a call
and takes the sync lock once (#373).
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass, field
from uuid import UUID

from mermia_api.pos import sales_reproject
from mermia_api.pos.sales_reproject import Conn

CHUNK_ORDERS = 100
LIST_ORDERS = 10
"""Orders one call lists and re-projects (#373): the sync lock is taken once a transaction, so
this only bounds how many stored documents are read ahead of the time check."""
COMMIT_S = 0.005
"""What a chunk leaves for its commit when it decides to take one more step."""
CHUNK_SECONDS = 0.25
"""How long one transaction holds a location's sync lock, at most (plus the commit): far under a
push's 10 s lock wait (`push_apply`). Locally a chunk is about 100 orders (2.5 to 4 ms an order,
#352); the cloud's round trips make each order 2 to 5 times slower, so there the time ends a chunk
first and the hold stays the same. The prediction covers the next list call too (#375); what it
cannot see coming (one statement that waits on another lock, up to `LOCK_TIMEOUT`) can pass it."""


@dataclass(frozen=True, slots=True)
class Chunk:
    """How much one transaction re-projects: it commits after `orders` orders or once it has held
    the location's sync lock for `seconds`, whichever comes first. `clock` is read before the
    first order and after each one (tests replace it)."""

    orders: int = CHUNK_ORDERS
    seconds: float = CHUNK_SECONDS
    clock: Callable[[], float] = field(default=time.perf_counter)


class Budget:
    """A chunk's time: `more` is asked after each order and answers False once the next step and
    the commit (`COMMIT_S`) would take the transaction past `chunk.seconds`, so the hold stays
    within it (the first order of a chunk always runs). The next step is another order (taken as
    1.5 times the average one so far) or, when the call in progress has re-projected all it
    listed, a new list call and its first order (1.5 times the longest such step so far, #375: an
    average over the orders hides the list call). `over` stays set after that."""

    def __init__(self, chunk: Chunk, began: float) -> None:
        self._chunk, self._began, self._last = chunk, began, began
        self.taken = 0
        self.over = False
        self._left = 0  # orders the call in progress still has to re-project
        self._first = True  # the next order is a call's first: its step holds the list call
        self._call_step = 0.0  # the longest step that held a list call

    def listing(self, size: int) -> None:
        """A call that lists `size` orders starts (the clock is not read here)."""
        self._left, self._first = size, True

    def more(self) -> bool:
        now = self._chunk.clock()
        step, self._last = now - self._last, now
        if self._first:
            self._call_step = max(self._call_step, step)
            self._first = False
        self.taken += 1
        self._left -= 1
        spent = now - self._began
        upcoming = self._call_step if self._left <= 0 else spent / self.taken
        self.over = spent + 1.5 * upcoming + COMMIT_S >= self._chunk.seconds
        return not self.over


def run_chunk(
    conn: Conn,
    tenant: UUID,
    ids: Sequence[UUID],
    chunk: Chunk,
    began: float,
    *,
    held_level: int = logging.WARNING,
    known_refused: Collection[UUID] = (),
) -> tuple[int, dict[UUID, str]]:
    """Re-projects the first orders of `ids` (one location's, in the order of a re-project:
    business date, then id) inside the caller's transaction, until the chunk is full or its time
    is up. `began` is the clock reading before the first re-project (it takes the sync lock).
    Answers how many orders of `ids` it re-projected and those that still have a gap."""
    budget = Budget(chunk, began)
    end = min(chunk.orders, len(ids))
    at = 0
    held: dict[UUID, str] = {}
    while at < end and not budget.over:
        batch = ids[at : min(at + LIST_ORDERS, end)]  # one list and, in this transaction, one lock
        budget.listing(len(batch))
        done = sales_reproject.reproject_in(
            conn,
            tenant,
            order_ids=batch,
            held_level=held_level,
            known_refused=known_refused,
            more=budget.more,
        )
        held.update(done.held)
        at += done.orders if done.cut else len(batch)
    return at, held


def try_cutover_lock(conn: Conn, tenant: UUID, location: UUID) -> bool:
    """The location's cut-over lock (TM-316) for this transaction, or False at once when a date
    change, an SR apply or another re-count of the location holds it."""
    row = conn.execute(
        "select app.pos_sales_try_cutover_lock(%s, %s)", (tenant, location)
    ).fetchone()
    return bool(row and row[0])
