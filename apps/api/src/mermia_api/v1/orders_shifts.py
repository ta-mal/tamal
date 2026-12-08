"""TM-176: the back office reads orders and shifts (docs/tamal/03-api-contract.md section 3,
"Orders and shifts"; signatures copied from apps/mock-api `routes_pos.py`).

- `GET /v1/orders`: the orders of the caller's locations, filtered by location, business date
  range, status, staff (who opened it or whom it is assigned to), flags and (v0.9, #176)
  table, in pages by id.
- `GET /v1/orders/{id}`: the order as the server stores it, with its whole trail.
- `GET /v1/shifts`: the shifts of the caller's locations, filtered by location, date and status.
- `GET /v1/shifts/{id}`: the shift report, the same one a tablet reads
  (`GET /v1/pos/shifts/{id}/report`).

Every route needs `reports.read`. The caller's locations are read as the person, so row-level
security decides them (as `GET /v1/me` lists them); then the documents are read as the backend,
filtered by them: a `location_id`, an order or a shift of any other location answers `404`, as
another tenant's does. Nothing here writes.

Held orders and orders before the location's Tamal start date are listed and counted like any
other: these are the POS's documents, not the sales facts.
"""

import datetime as dt
import logging
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query

from mermia_api.pos import order_reads
from mermia_api.pos.order_reads import OrderFilter, ShiftFilter
from tamal_contracts import pos as p
from tamal_contracts.common import ErrorResponse, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import not_found, unavailable
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession

log = logging.getLogger(__name__)

router = APIRouter(
    tags=["Orders and shifts"],
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
)

BACKEND_ROLE = "service_role"
STATEMENT_TIMEOUT = "10s"
RETRY_AFTER = 5


def _locations(s: Session, location_id: UUID | None) -> list[UUID]:
    """The caller's locations, read as the person (row-level security decides), narrowed to
    `location_id` when it is one of them; any other answers `404`."""
    s.require(P.reports_read)
    mine = [r[0] for r in s.conn.execute("select id from public.location order by id").fetchall()]
    if location_id is None:
        return mine
    if location_id not in mine:
        raise not_found("location")
    return [location_id]


@contextmanager
def _backend(s: Session) -> Iterator[None]:
    """The rest of the request's transaction as the backend, then back to the person."""
    s.conn.execute(f"set local role {BACKEND_ROLE}")
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    try:
        yield
    except psycopg.errors.QueryCanceled:
        log.warning("orders and shifts: a read ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    s.conn.execute("set local role authenticated")


@router.get("/orders", summary="List orders", **perm(P.reports_read))
def list_orders(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="First business date.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date.")] = None,
    status: Annotated[p.OrderStatus | None, Query()] = None,
    staff_id: Annotated[UUID | None, Query()] = None,
    flagged: Annotated[bool | None, Query(description="Only orders with sync flags.")] = None,
    table_id: Annotated[
        UUID | None, Query(description="Only orders at this table (since v0.9).")
    ] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[p.OrderSummary]:
    locations = _locations(s, location_id)
    where = OrderFilter(
        start=start, end=end, status=status, staff=staff_id, flagged=flagged, table=table_id
    )
    with _backend(s):
        rows = order_reads.order_rows(
            s.conn, s.caller.tenant_id, locations, where, after(cursor), limit + 1
        )
    return page(rows, limit, lambda o: o.id)


@router.get("/orders/{id}", summary="Read an order with its full trail", **perm(P.reports_read))
def get_order(id: UUID, s: UserSession) -> p.Order:
    locations = _locations(s, None)
    with _backend(s):
        order = order_reads.read_order(s.conn, s.caller.tenant_id, id, locations)
    if order is None:
        raise not_found("order")
    return order


@router.get("/shifts", summary="List cash shifts", **perm(P.reports_read))
def list_shifts(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query()] = None,
    end: Annotated[dt.date | None, Query()] = None,
    status: Annotated[p.ShiftStatus | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[p.Shift]:
    locations = _locations(s, location_id)
    where = ShiftFilter(start=start, end=end, status=status)
    with _backend(s):
        rows = order_reads.shift_rows(
            s.conn, s.caller.tenant_id, locations, where, after(cursor), limit + 1
        )
    return page(rows, limit, lambda x: x.id)


@router.get("/shifts/{id}", summary="Read a shift report", **perm(P.reports_read))
def get_shift_report(id: UUID, s: UserSession) -> p.ShiftReport:
    """The same numbers the device prints at the end of a shift, computed by the server."""
    locations = _locations(s, None)
    with _backend(s):
        report = order_reads.read_shift_report(s.conn, s.caller.tenant_id, id, locations)
    if report is None:
        raise not_found("shift")
    return report
