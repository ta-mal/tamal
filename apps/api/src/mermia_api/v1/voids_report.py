"""#1970 (v0.261.0, proposed, recommended default "anulaciones-del-dia"; waiter loop r90): `GET
/v1/reports/voids`, every dish taken off after a station got it on a business day's bills, with
who took it off, who allowed it and why, for "Cancelaciones" in a manager's "Ventas de hoy"
(docs/tamal/03-api-contract.md, "Today's voids"). Signature copied from apps/mock-api
`routes_erp.py`.

- **The server decides who is told**: `reports.read` (an owner, an admin, a manager, also in a
  PIN session's token; support); a cashier, a waiter or a cook is `403` before anything is read.
- **The server decides which day**, as `GET /v1/reports/sales`: with no `start` and `end`, the
  location's business day of the server's clock; the bills are those whose `business_date` the
  server set on those days, open ones too.
- The location is read as the person (row-level security decides it; one it does not see is
  `404`). Then, as the backend, the bills of those days at that location and the names of the
  people their voids name; `tamal_pos_core.day_voids` lists them, as the mock does. Nothing here
  writes.
"""

import datetime as dt
import logging
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query

from mermia_api.pos import order_reads
from tamal_contracts import finance as f
from tamal_contracts.common import ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_contracts.pos import Order
from tamal_pos_core import day_voids
from tamal_pos_core.context import business_date

from . import sales_report as sales
from .core import perm
from .errors import unavailable
from .session import UserSession

log = logging.getLogger(__name__)

router = APIRouter(tags=["Reports"])


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@router.get(
    "/reports/voids",
    summary="The voids of business days, one row each",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
        422: {"model": ErrorResponse, "description": "`validation_error`."},
    },
    **perm(P.reports_read),
)
def get_voids_report(
    s: UserSession,
    start: Annotated[
        dt.date | None,
        Query(description="First business date, inclusive. Left out with `end`: today."),
    ] = None,
    end: Annotated[
        dt.date | None,
        Query(description="Last business date, inclusive. Left out with `start`: today."),
    ] = None,
    location_id: Annotated[
        UUID | None, Query(description="None = the only location you can see.")
    ] = None,
) -> f.VoidsReport:
    s.require(P.reports_read)
    if (start is None) != (end is None):
        raise sales._refused(
            "start" if start is None else "end",
            "Send start and end together, or neither.",
            "Indica las dos fechas, o ninguna para hoy.",
        )
    location, zone, cutoff = sales._location(s, location_id)
    if start is None or end is None:
        start = end = business_date(_now(), zone, cutoff)
    if end < start or (end - start).days >= sales.MAX_DAYS:
        raise sales._refused(
            "end",
            f"The days must be in order and at most {sales.MAX_DAYS}.",
            f"Pide de 1 a {sales.MAX_DAYS} días, la fecha final después de la inicial.",
        )
    s.conn.execute(f"set local role {sales.BACKEND_ROLE}")
    s.conn.execute(f"set local statement_timeout = '{sales.STATEMENT_TIMEOUT}'")
    try:
        rows = s.conn.execute(
            sales._ORDERS,
            {"tenant": s.caller.tenant_id, "location": location, "start": start, "end": end},
        ).fetchall()
        orders = [o for r in rows if (o := order_reads._parsed(Order, r[0], r[1])) is not None]
        people = sorted(day_voids.people_of(orders))
        names = order_reads.staff_names(s.conn, s.caller.tenant_id, people)
    except psycopg.errors.QueryCanceled:
        log.warning("voids report: a read ran past %s, answered 503", sales.STATEMENT_TIMEOUT)
        raise unavailable(sales.RETRY_AFTER) from None
    s.conn.execute("set local role authenticated")
    return day_voids.day_voids(orders, location_id=location, start=start, end=end, names=names)
