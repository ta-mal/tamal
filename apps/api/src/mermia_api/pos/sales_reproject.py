"""TM-291: the sales facts of stored POS orders, after the push and again later.

A push projects only the orders it changed, and a device never sends a stored order again, so a
projection that fails once would never be retried by itself. Nothing here loses a sale for good:

- `record` writes one order's facts in a savepoint of its own. When the database refuses them,
  the order is still stored, the push goes on, and the order gets a durable gap
  (`public.pos_sales_gap`, reason `refused`) besides the ERROR log line. The database also gives
  a gap to an order whose facts do not count (`before cut-over`), it holds (`held: <flag>`,
  `out_of_window`, `out_of_bounds`) or wrote only in part or unbalanced (`unknown_item`,
  `payments_differ`); a whole projection clears it. `sales_approvals` clears a hold or moves the
  cut-over date, then re-projects.
- `gaps` is the reconcile: those gaps, plus every closed or cancelled order whose ticket is
  missing (stored before the projection existed) or stale.
- `reproject` rebuilds the facts of one order, a location-day or a range from the stored orders.
  It writes only what differs, so running it on facts that already match writes nothing. It
  holds the sync lock of each location it reads until it commits (pushes of those locations
  wait), so keep each call to a few days. The hourly job (`reproject_job`, TM-313) runs it over
  the gaps a re-project can heal, a few orders a call and a few a transaction (#352, #373).
"""

import datetime as dt
import logging
from collections.abc import Callable, Collection, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from psycopg.pq import TransactionStatus
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from mermia_api.pos import sales_facts
from mermia_api.pos.sales_facts import TicketFacts
from tamal_contracts.pos import Order

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]
Writer = Callable[[TicketFacts | None], str | None]
"""Writes one order's facts (None removes them) and answers its gap reason, or None."""

BEFORE_CUTOVER = "before cut-over"
"""The gap of an order whose location's SR data counts on its day (no cut-over date, or later)."""
BACKEND_ROLE = "service_role"
STATEMENT_TIMEOUT = "60s"
LOCK_TIMEOUT = "10s"
"""A busy location (a push holding its lock) fails the run fast; run it again later."""
_REFUSED = (
    "pos_document_refused"  # the constraint our own 42501s carry (push_apply.DOCUMENT_REFUSED)
)
_FACT_ERRORS = (
    psycopg.errors.IntegrityError,  # 23xxx
    psycopg.errors.DataError,  # 22xxx
    psycopg.errors.InsufficientPrivilege,  # 42501: only with _REFUSED
)


@dataclass(frozen=True, slots=True)
class Gap:
    order_id: UUID
    location_id: UUID
    business_date: dt.date
    reason: str
    """`refused`, `out_of_window`, `out_of_bounds`, `unknown_item`, `payments_differ`,
    `merged_away` (an emptied merged-away order whose ticket keeps its voids; TM-333; listed
    until a manager acknowledges it, TM-338),
    `before cut-over`, `held: <flag>` (permission_missing, sync_conflict, identity_unverified,
    price_changed or merged_into), `missing` or `stale`."""
    detail: str
    change_seq: int
    """The order's version as listed: what a person reviews, and what `clear_hold` takes."""


@dataclass(frozen=True, slots=True)
class Reprojection:
    orders: int
    """The stored orders looked at."""
    held: dict[UUID, str]
    """The orders that still have a gap after the run, with its reason."""
    cut: bool = False
    """The call stopped before its last order (`reproject_in`'s `more` said so)."""


def record(
    conn: Conn,
    tenant_id: UUID,
    order: Order,
    write: Writer,
    *,
    held_level: int = logging.WARNING,
    refused_level: int = logging.ERROR,
) -> str | None:
    """One stored order's facts, in a savepoint: the order stays stored whatever happens here.
    Answers its gap reason, or None when its facts are whole. A fact the database refuses is
    logged at `refused_level` and marked; a time limit or a lost connection propagates. Facts held
    or not whole are logged at `held_level`: the hourly job passes INFO, since it re-projects the
    same orders every hour and its own lines count them (#354); it passes INFO as `refused_level`
    for an order already refused before the run (#369)."""
    facts = sales_facts.project(order)  # through the module: tests swap it
    try:
        with conn.transaction():
            reason = write(facts)
    except _FACT_ERRORS as exc:
        if (
            isinstance(exc, psycopg.errors.InsufficientPrivilege)
            and exc.diag.constraint_name != _REFUSED
        ):
            raise  # not the order's: a grant lost in a deploy fails the whole call
        log_refused(
            order.id,
            exc.sqlstate,
            exc.diag.constraint_name or exc.diag.message_primary,
            level=refused_level,
        )
        detail = f"sqlstate {exc.sqlstate}"
        if exc.diag.constraint_name:
            detail += f", constraint {exc.diag.constraint_name}"
        conn.execute("select app.pos_sales_refused(%s, %s, %s)", (tenant_id, order.id, detail))
        return "refused"
    log_gap(order.id, reason, held_level=held_level)
    return reason


def log_refused(
    order_id: UUID, sqlstate: str | None, rule: str | None, *, level: int = logging.ERROR
) -> None:
    """The log line of facts the database refused (`record`, and the push's one call)."""
    log.log(level, "pos sales facts of order %s not written: %s %s", order_id, sqlstate, rule)


def log_gap(order_id: UUID, reason: str | None, *, held_level: int = logging.WARNING) -> None:
    """The log line of an order's gap reason, if it has one (`record`, and the push's one
    call)."""
    if reason == BEFORE_CUTOVER:  # the location's SR data counts that day: as it should be
        log.info("pos sales facts of order %s do not count: %s", order_id, reason)
    elif reason is not None:
        log.log(
            held_level, "pos sales facts of order %s are held or not whole: %s", order_id, reason
        )


Days = tuple[dt.date | None, dt.date | None]
"""Business dates, both ends inclusive; None leaves that end open."""


def reproject(
    conn: Conn,
    tenant_id: UUID,
    *,
    order_id: UUID | None = None,
    location_id: UUID | None = None,
    days: Days | None = None,
) -> Reprojection:
    """Rebuild the facts of the tenant's stored orders: one (`order_id`), or those of a location
    (every location when None) with a business date in `days` (every date when None).
    One transaction as service_role; the connection must have none open."""
    with backend(conn):
        done = reproject_in(conn, tenant_id, order_id=order_id, location_id=location_id, days=days)
    return done


def reproject_in(
    conn: Conn,
    tenant_id: UUID,
    *,
    order_id: UUID | None = None,
    location_id: UUID | None = None,
    days: Days | None = None,
    held_level: int = logging.WARNING,
    known_refused: Collection[UUID] = (),
    order_ids: Sequence[UUID] | None = None,
    more: Callable[[], bool] | None = None,
) -> Reprojection:
    """`reproject` inside a transaction the caller opened with `backend`. `held_level` is
    `record`'s, for each order. A refusal of an order in `known_refused` (already refused before
    this run) is logged at `held_level`, not ERROR: its first refusal was already logged (#369).
    `order_ids` lists exactly those orders in one call, under the sync lock taken once for the
    transaction (#373); it takes no `order_id`, `location_id` or `days` (a ValueError: they would
    be ignored, #375). `more` is asked after each order: when it answers False the call stops
    there and `Reprojection.cut` says orders are left (the caller takes them in its next call)."""
    held: dict[UUID, str] = {}
    if order_ids is not None and (
        order_id is not None or location_id is not None or days is not None
    ):
        raise ValueError("order_ids lists exactly those orders: give no order_id, location or days")
    if order_ids is not None:
        rows = conn.execute(
            "select id, document from app.pos_sales_orders_of(%s, %s)", (tenant_id, list(order_ids))
        ).fetchall()
    else:
        rows = conn.execute(
            "select id, document from app.pos_sales_orders(%s, %s, %s, %s, %s)",
            (tenant_id, order_id, location_id, *(days or (None, None))),
        ).fetchall()
    done = 0
    for stored_id, document in rows:
        done += 1
        try:
            order = Order.model_validate_json(document)
        except ValidationError:  # stored before a limit of the contract existed
            conn.execute(
                "select app.pos_sales_refused(%s, %s, %s)",
                (tenant_id, stored_id, "the stored order is outside the contract's models"),
            )
            held[stored_id] = "refused"
        else:

            def write(facts: TicketFacts | None, order: Order = order) -> str | None:
                payload = None if facts is None else Jsonb(facts.as_json())
                row = conn.execute(
                    "select app.pos_reproject_order(%s, %s, %s)", (tenant_id, order.id, payload)
                ).fetchone()
                assert row is not None
                return None if row[0] is None else str(row[0])

            reason = record(
                conn,
                tenant_id,
                order,
                write,
                held_level=held_level,
                refused_level=held_level if order.id in known_refused else logging.ERROR,
            )
            if reason is not None:
                held[order.id] = reason
        if more is not None and not more():
            break
    return Reprojection(orders=done, held=held, cut=done < len(rows))


def gaps(
    conn: Conn,
    tenant_id: UUID,
    *,
    location_id: UUID | None = None,
    days: Days | None = None,
) -> list[Gap]:
    """The reconcile: the tenant's stored orders whose facts are held, refused, not whole,
    missing or stale, by business date. A `merged_away` row a manager acknowledged
    (`sales_approvals.acknowledge`) is left out until the order changes again (TM-338)."""
    with backend(conn):
        listed = gaps_in(conn, tenant_id, location_id=location_id, days=days)
    return listed


def gaps_in(
    conn: Conn,
    tenant_id: UUID,
    *,
    location_id: UUID | None = None,
    days: Days | None = None,
) -> list[Gap]:
    """`gaps` inside a transaction the caller opened with `backend` (the hourly job pins
    `app.today` in it first, #353)."""
    rows = conn.execute(
        "select order_id, location_id, business_date, reason, detail, change_seq"
        " from app.pos_sales_gaps(%s, %s, %s, %s)",
        (tenant_id, location_id, *(days or (None, None))),
    ).fetchall()
    return [Gap(*row) for row in rows]


@contextmanager
def backend(conn: Conn) -> Iterator[None]:
    """One transaction as service_role, with this module's time limits; it commits when the
    block ends. The connection must not be autocommit and must have no transaction open."""
    if conn.autocommit or conn.info.transaction_status != TransactionStatus.IDLE:
        raise ValueError("needs a connection that is not autocommit and has no transaction open")
    with conn.transaction():
        become_backend(conn)
        yield


def become_backend(conn: Conn) -> None:
    """Inside a transaction the caller opened: run the rest of it as service_role, with this
    module's time limits (a request's transaction switches back with `set local role`)."""
    conn.execute(f"set local role {BACKEND_ROLE}")
    conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
