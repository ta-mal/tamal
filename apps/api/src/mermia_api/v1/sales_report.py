"""#1757 (v0.182.0, proposed, recommended default "ventas-hoy"; waiter loop r36): `GET
/v1/reports/sales` by hour and by waiter, for a manager's "Ventas de hoy" on the tablet
(docs/tamal/03-api-contract.md, "Today's sales"), and since TM-1859 by dish (#1859, proposed,
"mas-vendido": "Lo más vendido hoy"). TM-2238 adds days, up to a year (past `MAX_DAYS` with most
bills added up by the database, `_BY_DAY`). TM-2237 adds payment methods and the office's dated
dish refunds under the same permission and day. Signature copied from
apps/mock-api `routes_erp.py`.

- **The server decides who is told**: `reports.read` (an owner, an admin, a manager, also in a
  PIN session's token; support); a cashier, a waiter or a cook is `403` before anything is read.
- **The server decides which day**: with no `start` and `end`, the location's business day of
  the server's clock (its time zone and `business_day_cutoff`, the corte's boundary); the bills
  are those whose `business_date` the server set on that day at their first push.
- The location is read as the person, so row-level security decides it (a PIN session sees
  only its device's location): one it does not see is `404`, as another tenant's is. Then, as
  the backend, the bills of those days at that location and the names of their people;
  `tamal_pos_core.day_sales` adds them up, as the mock does. Nothing here writes.
"""

import datetime as dt
import logging
from dataclasses import fields
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query
from psycopg.rows import dict_row

from mermia_api.pos import order_reads
from tamal_contracts import finance as f
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_contracts.pos import Order, OrderEventKind
from tamal_pos_core import day_sales
from tamal_pos_core.context import business_date
from tamal_pos_core.dish_refund import REFUND_REACH_DAYS
from tamal_pos_core.hand_overs import canonical_staff

from .core import perm
from .errors import ApiError, not_found, unavailable
from .session import UserSession

log = logging.getLogger(__name__)

router = APIRouter(tags=["Reports"])

BACKEND_ROLE = "service_role"
STATEMENT_TIMEOUT = "10s"
RETRY_AFTER = 5
MAX_DAYS = 7
"""The most business days one answer reads the bills of (each bill is a whole document). By
`day`, `day_sales.MAX_DAYS_BY_DAY`."""
_SUMMED = tuple(each.name for each in fields(day_sales.Summed))

# TM-2030 (proposed): also the location's bills of a business date up to `REFUND_REACH_DAYS`
# before `start` with a dish refund (`dish_refunded`), as the corte reads them: a dish refunded
# today of an earlier bill comes off today (`day_sales.day_refunds` decides which fall on these
# days; their sales stay on their own day).
_ORDERS = f"""
select o.id, app.pos_order_document(o.tenant_id, o.id)::text,
       exists (select 1 from public.sale_ticket t
               where t.tenant_id = o.tenant_id and t.voids_only
                 and t.id = app.pos_sales_fact_id(o.tenant_id, 'order', o.id))
from public.pos_order o
where o.tenant_id = %(tenant)s and o.location_id = %(location)s
  and o.business_date between %(start)s::date - {REFUND_REACH_DAYS} and %(end)s
  and (o.business_date >= %(start)s
       or exists (select 1 from public.pos_order_event e
                  where e.tenant_id = o.tenant_id and e.order_id = o.id
                    and e.kind = 'dish_refunded'))
order by o.id
"""

# TM-2238: by day, a year is too many documents (about 170 microseconds and 27 KB each, 73,000 of
# them at a busy place). Only the bills that need the rule in `day_sales` are read (`need`): merged
# ones and the ones merged into (tickets and carried voids), dish refunds (of up to
# `REFUND_REACH_DAYS` before `start` too), walkouts (#1994: a sale only for what was paid) and
# partial voids. The rest is added up where it is
# stored, by business date, as `day_sales` counts each: a closed bill is a ticket, every standing
# payment's tip but a `qr` in review (#950), and the sent dishes taken off the ended ones at their
# gross. Never from the sales facts: a bill those could not take is here all the same.
# One statement, so one snapshot: a push that lands meanwhile is all in or all out.
# A row is a document (`id`) or a day's sums (`day`). A document outside the contract in `need`
# is dropped and logged; a plain such bill is counted.
_BY_DAY = f"""
with bills as (
  select id, business_date, status, total, discount_total, flags, merged_into_order_id
  from public.pos_order
  where tenant_id = %(tenant)s and location_id = %(location)s
    and business_date between %(start)s and %(end)s
),
need as (
  select id from bills where merged_into_order_id is not null
  union
  select e.order_id from bills b
  join public.pos_order_event e on e.tenant_id = %(tenant)s and e.order_id = b.id
  where e.kind in ('merged_in', 'dish_refunded', 'walked_out')
  union
  select x.order_id from bills b
  join public.pos_order_line x on x.tenant_id = %(tenant)s and x.order_id = b.id
  where x.void_at is not null and x.sent_at is not null
    and exists (select 1 from public.pos_order_line r
                where r.tenant_id = x.tenant_id and r.order_id = x.order_id and r.id <> x.id
                  and r.sent_at = x.sent_at and r.round_id is not distinct from x.round_id
                  and r.menu_item_id = x.menu_item_id and r.created_by = x.void_by
                  and r.created_at_device = x.void_at)
  union
  select o.id from public.pos_order o
  where o.tenant_id = %(tenant)s and o.location_id = %(location)s
    and o.business_date >= %(start)s::date - {REFUND_REACH_DAYS} and o.business_date < %(start)s
    and exists (select 1 from public.pos_order_event e
                where e.tenant_id = o.tenant_id and e.order_id = o.id
                  and e.kind = 'dish_refunded')
),
plain as (select * from bills b where not exists (select 1 from need n where n.id = b.id)),
parts as (
  select business_date as day, 1 as tickets, total as net_sales, discount_total as discounts,
         0 as tips, 0 as voids_count, 0 as voids_amount
  from plain where status = 'closed'
  union all
  select b.business_date, 0, 0, 0, y.tip, 0, 0 from plain b
  join public.pos_payment y on y.tenant_id = %(tenant)s and y.order_id = b.id
  where y.reversal_at is null and not (y.method::text = 'qr' and 'device_qr_fact' = any(b.flags))
  union all
  select b.business_date, 0, 0, 0, 0, 1, x.gross from plain b
  join public.pos_order_line x on x.tenant_id = %(tenant)s and x.order_id = b.id
  where b.status <> 'open' and x.void_at is not null and x.sent_at is not null
)
select o.id, app.pos_order_document(o.tenant_id, o.id)::text as document,
       exists (select 1 from public.sale_ticket t
               where t.tenant_id = o.tenant_id and t.voids_only
                 and t.id = app.pos_sales_fact_id(o.tenant_id, 'order', o.id)) as voids_only,
       null::date as day, null::bigint as tickets, null::bigint as net_sales,
       null::bigint as discounts, null::bigint as tips, null::bigint as voids_count,
       null::bigint as voids_amount
from public.pos_order o
where o.tenant_id = %(tenant)s and o.id in (select id from need)
union all
select null, null, null, day, sum(tickets), sum(net_sales), sum(discounts), sum(tips),
       sum(voids_count), sum(voids_amount)
from parts group by day
order by id
"""


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _refused(field: str, message: str, message_es: str) -> ApiError:
    return ApiError(
        422,
        ErrorCode.validation_error,
        message,
        message_es,
        details=[ErrorDetail(field=field, message="refused")],
    )


@router.get(
    "/reports/sales",
    summary="Sales grouped one way",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
        422: {"model": ErrorResponse, "description": "`validation_error`."},
    },
    **perm(P.reports_read),
)
def get_sales_report(
    s: UserSession,
    group_by: Annotated[f.SalesGroupBy, Query()],
    start: Annotated[
        dt.date | None,
        Query(description="First business date, inclusive. Left out with `end`: today."),
    ] = None,
    end: Annotated[
        dt.date | None,
        Query(description="Last business date, inclusive. Left out with `start`: today."),
    ] = None,
    location_id: Annotated[
        UUID | None, Query(description="None = every location you can see.")
    ] = None,
    item_refunds_by_date: Annotated[
        bool,
        Query(
            description="For item, report refunds on their business date separately "
            "from sales. Default keeps the tablet ranking. Other groupings ignore this flag."
        ),
    ] = False,
) -> f.SalesReport:
    s.require(P.reports_read)
    if (start is None) != (end is None):
        raise _refused(
            "start" if start is None else "end",
            "Send start and end together, or neither.",
            "Indica las dos fechas, o ninguna para hoy.",
        )
    # TODO: #1757 the other groupings (category, channel) from the sales facts.
    if group_by not in day_sales.GROUPS:
        raise _refused(
            "group_by",
            "Only day, hour, staff, item and payment_method are grouped on this server for now.",
            "Por ahora solo se agrupa por día, por hora, por mesero, por platillo o por forma "
            "de pago.",
        )
    location, zone, cutoff = _location(s, location_id)
    if start is None or end is None:
        start = end = business_date(_now(), zone, cutoff)
    most = day_sales.MAX_DAYS_BY_DAY if group_by is f.SalesGroupBy.day else MAX_DAYS
    if end < start or (end - start).days >= most:
        raise _refused(
            "end",
            f"The days must be in order and at most {most}.",
            f"Pide de 1 a {most} días, la fecha final después de la inicial.",
        )
    s.conn.execute(f"set local role {BACKEND_ROLE}")
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    asked: dict[str, Any] = {
        "tenant": s.caller.tenant_id, "location": location, "start": start, "end": end,
    }  # fmt: skip
    summed: dict[dt.date, day_sales.Summed] = {}
    try:
        # Up to MAX_DAYS `day` reads what the other groupings read, so they cannot disagree;
        # past it there is no other table to disagree with.
        if (end - start).days >= MAX_DAYS:  # only `day` gets this far
            # shortcut: these documents are held all at once (a few percent of the bills); read
            # them month by month if a place merges or partly voids most of its bills
            found = s.conn.cursor(row_factory=dict_row).execute(_BY_DAY, asked).fetchall()
            rows = [(r["id"], r["document"], r["voids_only"]) for r in found if r["id"] is not None]
            summed = {
                r["day"]: day_sales.Summed(**{k: int(r[k]) for k in _SUMMED})
                for r in found
                if r["id"] is None
            }
        else:
            rows = s.conn.execute(_ORDERS, asked).fetchall()
        orders = [o for r in rows if (o := order_reads._parsed(Order, r[0], r[1])) is not None]
        names = order_reads.staff_names(s.conn, s.caller.tenant_id, sorted(_people(orders)))
    except psycopg.errors.QueryCanceled:
        log.warning("sales report: a read ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    s.conn.execute("set local role authenticated")
    lines, total = day_sales.day_sales(
        orders,
        item_refunds_by_date=item_refunds_by_date,
        group_by=group_by,
        start=start,
        end=end,
        timezone=zone,
        names=names,
        voids_only={r[0] for r in rows if r[2]},
        cutoff=cutoff,
        summed=summed,
    )
    return f.SalesReport(
        location_id=location, start=start, end=end, group_by=group_by, rows=lines, total=total
    )


def _location(s: UserSession, location_id: UUID | None) -> tuple[UUID, str, dt.time]:
    """The location asked, or the only one the caller sees, read as the person (row-level
    security decides); its time zone and cutoff. Another is `404`; none named while the caller
    sees more than one is `422`."""
    rows = s.conn.execute(
        "select id, timezone, business_day_cutoff from public.location order by id"
    ).fetchall()
    if location_id is not None:
        rows = [r for r in rows if r[0] == location_id]
    if not rows:
        raise not_found("location")
    if len(rows) > 1:
        raise _refused(
            "location_id",
            "Name the location: you can see more than one.",
            "Elige la sucursal.",
        )
    return rows[0][0], str(rows[0][1]), rows[0][2]


def _people(orders: list[Order]) -> set[UUID]:
    """Everyone a row may name: who opened each bill and whom a hand-over gave it to."""
    found: set[UUID] = set()
    for o in orders:
        found.add(o.opened_by)
        for e in o.events:
            if e.kind is OrderEventKind.waiter_changed:
                who = canonical_staff(e.data.get("to"))
                if who is not None:
                    found.add(who)
    return found
