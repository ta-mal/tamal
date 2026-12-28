"""TM-176: the back office reads orders and shifts (docs/tamal/03-api-contract.md section 3,
"Orders and shifts"; signatures copied from apps/mock-api `routes_pos.py`).

- `GET /v1/orders`: the orders of the caller's locations, filtered by location, business date
  range, status, staff (who opened it or whom it is assigned to), flags and (v0.9, #176)
  table, in pages by id.
- `GET /v1/orders/{id}`: the order as the server stores it, with its whole trail.
- `GET /v1/shifts`: the shifts of the caller's locations, filtered by location, date and status.
- `GET /v1/shifts/{id}`: the shift report, the same one a tablet reads
  (`GET /v1/pos/shifts/{id}/report`).

- `GET /v1/shifts/{id}/stray-payments` (v0.26, #416): every stray payment of the shift report,
  a page at a time, the biggest first, so one the report's 50 left out can be found.

Every route needs `reports.read`; an open shift's report also `pos.reopen` (#1666, the blind
count: `tamal_pos_core.blind_count`); the stray payments also `sales.review` (an owner, admin or
manager with their own account: a PIN session never has it). The caller's locations are read
as the person, so row-level security decides them (as `GET /v1/me` lists them); then the
documents are read as the backend, filtered by them: a `location_id`, an order or a shift of any
other location answers `404`, as another tenant's does. Nothing here writes.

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

from mermia_api.pos import order_reads, stray_reads
from mermia_api.pos.order_reads import OrderFilter, ShiftFilter
from tamal_contracts import pos as p
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.identity import SessionKind
from tamal_contracts.permissions import Permission as P
from tamal_pos_core.blind_count import may_see_drawer_cash
from tamal_pos_core.strays import StrayKey, decode_stray_cursor, encode_stray_cursor

from .core import perm
from .errors import ApiError, forbidden, not_found, unavailable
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
    """#1743 (proposed, the blind count of #1666): a shift still open is listed only to someone
    who may reopen; its float and the values its tablets sent complete what its drawer should
    hold. Left out in the query, so a page is still `limit` long. Row-level security holds the
    same rule for a person's session since #1753 (`20261228170000_pos_open_shift_reopen_only.sql`);
    this read runs as the backend, so the filter here is what applies."""
    locations = _locations(s, location_id)
    open_too = may_see_drawer_cash(s.caller.permissions, counted=False)
    where = ShiftFilter(start=start, end=end, status=status, counted_only=not open_too)
    with _backend(s):
        rows = order_reads.shift_rows(
            s.conn, s.caller.tenant_id, locations, where, after(cursor), limit + 1
        )
    return page(rows, limit, lambda x: x.id)


@router.get("/shifts/{id}", summary="Read a shift report", **perm(P.reports_read))
def get_shift_report(id: UUID, s: UserSession) -> p.ShiftReport:
    """The same numbers the device prints at the end of a shift, computed by the server.

    #1666 (proposed, "conteo-ciego"): an open shift's report holds what its drawer should hold,
    so it is answered only to someone who may reopen (`blind_count.may_see_drawer_cash`); a
    counted one to any reader."""
    locations = _locations(s, None)
    with _backend(s):
        report = order_reads.read_shift_report(s.conn, s.caller.tenant_id, id, locations)
    if report is None:
        raise not_found("shift")
    if not may_see_drawer_cash(s.caller.permissions, counted=report.shift.close is not None):
        raise forbidden()
    return report


def _stray_after(cursor: str | None) -> StrayKey | None:
    """The place a stray page starts after. A malformed cursor answers 422 (in the words the
    other lists use, `pages.after`)."""
    if cursor is None:
        return None
    try:
        return decode_stray_cursor(cursor)
    except ValueError as exc:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The cursor is not one this API wrote.",
            "Revisa los datos e intenta de nuevo.",
            [ErrorDetail(field="cursor", message="unknown cursor")],
        ) from exc


@router.get(
    "/shifts/{id}/stray-payments",
    summary="List every stray payment of a shift",
    description="Since v0.26 (#416): every payment `stray_payments` of the shift report would "
    "list, not only its 50, in the order the report keeps them: the biggest `amount` + `tip` "
    "first, then the earliest, so the first page of 50 is the report's list. For an owner, "
    "admin or manager with their own account, never a PIN session.",
    **perm(P.sales_review),
)
def list_stray_payments(
    id: UUID, s: UserSession, limit: Limit = 50, cursor: CursorParam = None
) -> Page[p.StrayPayment]:
    s.require(P.sales_review)
    if s.caller.session is not SessionKind.account:
        raise forbidden()  # `sales.review` is never a PIN session's, whatever `require` says
    locations = _locations(s, None)
    after_key = _stray_after(cursor)
    with _backend(s):
        rows = stray_reads.stray_rows(
            s.conn, s.caller.tenant_id, id, locations, after_key, limit + 1
        )
    if rows is None:
        raise not_found("shift")
    more = len(rows) > limit
    return Page[p.StrayPayment](
        items=[row for _, row in rows[:limit]],
        next_cursor=encode_stray_cursor(rows[limit - 1][0]) if more else None,
    )
