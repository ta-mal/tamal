"""#312: what the sales review routes read, as the backend, and how a row becomes the contract's.

The reconcile (`app.pos_sales_gaps`) and the start-date tables are the backend's only: no person's
policy reads them. So every query here runs as `service_role` inside the request's transaction,
and takes the caller's locations (`scope`, read as the person under row-level security) as an
argument: the database functions do not filter by location, these queries do.
"""

import base64
import binascii
import datetime as dt
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from mermia_api.pos import sales_rules
from mermia_api.pos.sales_reproject import Conn
from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode, ErrorDetail
from tamal_contracts.permissions import Role
from tamal_contracts.pos import OrderStatus

from .errors import ApiError

BEFORE_CUTOVER = "before cut-over"
HELD = "held: "

_ROWS = """
select x.* from (
  select g.order_id, g.location_id, g.business_date,
         case when g.reason = 'cut-over pending' then k.reason else g.reason end as reason,
         g.change_seq, o.folio, o.status::text, o.total, o.paid, o.merged_into_order_id,
         (select t.total + (select coalesce(sum(r.total), 0) from public.sale_ticket r
                            where r.tenant_id = t.tenant_id and r.refund_of = t.id)::bigint
          from public.sale_ticket t
          where t.tenant_id = %(tenant)s
            and t.id = app.pos_sales_fact_id(%(tenant)s, 'order', g.order_id)) as counted_total,
         app.pos_sales_lines_go_to(%(tenant)s, g.order_id) as lines_go_to
  from unnest(%(scope)s::uuid[]) as sc(id)
  cross join lateral app.pos_sales_gaps(
    %(tenant)s, sc.id, greatest(%(start)s::date, %(after_day)s::date), %(end)s::date
  ) g
  join public.pos_order o on o.tenant_id = %(tenant)s and o.id = g.order_id
  left join public.pos_sales_gap k
    on g.reason = 'cut-over pending' and k.tenant_id = %(tenant)s and k.order_id = g.order_id
   and not (k.reason = 'merged_away' and k.acknowledged_seq is not distinct from o.change_seq)
  where (%(location)s::uuid is null or sc.id = %(location)s::uuid)
    and (%(order)s::uuid is null or g.order_id = %(order)s::uuid)
    and (g.business_date, g.order_id) > (%(after_day)s, %(after_id)s)
) x
where x.reason is not null and (%(before)s or x.reason <> 'before cut-over')
order by x.business_date, x.order_id
limit %(limit)s
"""
"""While a move of the start date is re-counted (TM-314) the reconcile lists the location's orders
still to re-count as `cut-over pending`, a reason the contract does not have: each is listed by
the reason it stored (`pos_sales_gap`; a hold stays a hold and can be cleared, an acknowledged
`merged_away` stays out), and one with none is left out: its re-count decides, in seconds.

The reconcile is computed per location of the caller's scope (never for the tenant's other
locations) and from the page's first day; the counted ticket is read by its key, as the reconcile
reads it (#348)."""
FIRST = (dt.date.min, UUID(int=0))
"""Before every row: the list's keyset, by business date then id (an order's or a shift's)."""


class Refused(Exception):
    """A refusal answered with a commit: the audit row of the refusal stays. `record`: the audit
    row the route writes (action, entity type, entity id, after); None when the database wrote
    its own."""

    def __init__(
        self, error: ApiError, record: tuple[str, str, UUID, dict[str, Any]] | None
    ) -> None:
        super().__init__(error.body.message)
        self.error = error
        self.record = record


def rule_refusal(r: sales_rules.Refusal) -> ApiError:
    return ApiError(403, r.code, r.message, r.message_es)


@dataclass(frozen=True, slots=True)
class Who:
    """The caller as the rules see them."""

    tenant_id: UUID
    user_id: UUID
    role: Role
    pin: bool


def reason_of(db_reason: str) -> tuple[s.ReviewReason, s.HoldCause | None]:
    """The database's gap reason as the wire says it (`held: <flag>`, `before cut-over`)."""
    if db_reason.startswith(HELD):
        return s.ReviewReason.held, s.HoldCause(db_reason.removeprefix(HELD))
    if db_reason == BEFORE_CUTOVER:
        return s.ReviewReason.before_cutover, None
    return s.ReviewReason(db_reason), None


def rows(
    conn: Conn,
    who: Who,
    scope: list[UUID],
    *,
    location: UUID | None = None,
    start: dt.date | None = None,
    end: dt.date | None = None,
    before: bool = False,
    order: UUID | None = None,
    after: tuple[dt.date, UUID] = FIRST,
    limit: int = 1000,
) -> list[s.SalesReviewItem]:
    """The reconcile rows of the caller's locations, by business date then order id."""
    found = conn.execute(
        _ROWS,
        {
            "tenant": who.tenant_id,
            "location": location,
            "start": start,
            "end": end,
            "scope": scope,
            "before": before,
            "order": order,
            "after_day": after[0],
            "after_id": after[1],
            "limit": limit,
        },
    ).fetchall()
    held = [r[0] for r in found if r[3].startswith(HELD)]
    own = (
        sales_rules.own_holds(conn, who.tenant_id, who.user_id, held)
        if sales_rules.needs_own_check(who.role)
        else {}
    )
    return [_item(r, who, own.get(r[0])) for r in found]


def _item(r: tuple[Any, ...], who: Who, own: sales_rules.Refusal | None) -> s.SalesReviewItem:
    reason, cause = reason_of(r[3])
    action = s.ACTION_OF.get(reason)
    refusal = (
        None
        if action is None
        else sales_rules.act_refusal(who.role, pin=who.pin, action=action, own=own)
    )
    merge = cause is s.HoldCause.merged_into or reason is s.ReviewReason.merged_away
    status = OrderStatus(r[6])
    held_merge = cause is s.HoldCause.merged_into and status is OrderStatus.closed
    return s.SalesReviewItem(
        order_id=r[0],
        location_id=r[1],
        business_date=r[2],
        folio=r[5],
        status=status,
        reason=reason,
        held_because=cause,
        merged_into_order_id=r[9] if merge else None,
        lines_go_to_order_id=r[11] if held_merge else None,
        total=r[7],
        paid=r[8],
        counted_total=r[10],
        change_seq=r[4],
        action=action,
        can_act=action is not None and refusal is None,
        cannot_act_es=None if refusal is None else refusal.message_es,
        why_es=s.why_es(reason, cause),
    )


def listed(item: s.SalesReviewItem | s.ShiftReviewItem) -> tuple[dt.date, UUID]:
    """Where a row sorts (and a page starts after): its business date, then its id. Postgres
    orders uuids as their bytes, as Python's UUID does, so both kinds merge in one order."""
    row_id = item.order_id if isinstance(item, s.SalesReviewItem) else item.shift_id
    return item.business_date, row_id


def cursor_of(item: s.SalesReviewItem | s.ShiftReviewItem) -> str:
    day, row_id = listed(item)
    raw = day.isoformat().encode() + row_id.bytes
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def after_cursor(cursor: str | None) -> tuple[dt.date, UUID]:
    """Where the page starts. A cursor the server did not write answers 422."""
    if cursor is None:
        return FIRST
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4))
        return dt.date.fromisoformat(raw[:10].decode()), UUID(bytes=raw[10:])
    except (binascii.Error, ValueError, UnicodeDecodeError) as exc:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The cursor is not one this API wrote.",
            "Revisa los datos e intenta de nuevo.",
            [ErrorDetail(field="cursor", message="unknown cursor")],
        ) from exc


def order_location(conn: Conn, tenant_id: UUID, order_id: UUID) -> UUID | None:
    row = conn.execute(
        "select location_id from public.pos_order where tenant_id = %s and id = %s",
        (tenant_id, order_id),
    ).fetchone()
    return None if row is None else row[0]


def held_at(conn: Conn, tenant_id: UUID, order_id: UUID, change_seq: int) -> bool:
    """The order is at `change_seq` and its gap is a hold: what a clearance would approve."""
    row = conn.execute(
        """select 1 from public.pos_order o
           join public.pos_sales_gap g on g.tenant_id = o.tenant_id and g.order_id = o.id
           where o.tenant_id = %s and o.id = %s and o.change_seq = %s
             and g.reason like 'held: %%'""",
        (tenant_id, order_id, change_seq),
    ).fetchone()
    return row is not None


@dataclass(frozen=True, slots=True)
class Dates:
    """What a location's start date reads from."""

    date: dt.date | None
    set_by: UUID | None
    first_paired_on: dt.date | None
    sr_sales_until: dt.date | None


def dates(conn: Conn, tenant_id: UUID, location_id: UUID) -> Dates:
    row = conn.execute(
        """select cutover_date, set_by from public.pos_sales_cutover
           where tenant_id = %s and location_id = %s""",
        (tenant_id, location_id),
    ).fetchone()
    return Dates(
        date=None if row is None else row[0],
        set_by=None if row is None else row[1],
        first_paired_on=sales_rules.one_date(
            conn, sales_rules.FIRST_PAIRED_ON, tenant_id, location_id
        ),
        sr_sales_until=sales_rules.one_date(
            conn, sales_rules.SR_SALES_UNTIL, tenant_id, location_id
        ),
    )


def recounting(conn: Conn, tenant_id: UUID, location_id: UUID) -> tuple[dt.date, dt.date] | None:
    """The days of the location's pending start-date re-count as they stand now: from the
    first to the last of them that has a POS order, up to its business today (a move from or to
    no date runs to business tomorrow, which has no sales yet); None when no such day is left
    (v0.11, #394; only days with POS orders since v0.13.1, #407)."""
    row = conn.execute(
        """select min(o.business_date), max(o.business_date)
           from public.pos_sales_cutover_pending q
           cross join (select app.business_today(%(location)s) as today) h
           join public.pos_order o on o.tenant_id = q.tenant_id and o.location_id = q.location_id
             and o.business_date between q.from_date and least(q.to_date, h.today)
           where q.tenant_id = %(tenant)s and q.location_id = %(location)s""",
        {"tenant": tenant_id, "location": location_id},
    ).fetchone()
    return None if row is None or row[0] is None else (row[0], row[1])


def cutover(conn: Conn, who: Who, location_id: UUID) -> s.LocationCutover:
    d = dates(conn, who.tenant_id, location_id)
    counts = sales_rules.counting(d.date, d.set_by)
    refusal = sales_rules.set_refusal(who.role, pin=who.pin)
    days = recounting(conn, who.tenant_id, location_id)
    return s.LocationCutover(
        recounting_from=None if days is None else days[0],
        recounting_to=None if days is None else days[1],
        recounting_es=None if days is None else s.recounting_es(*days),
        location_id=location_id,
        status=counts.status,
        cutover_date=counts.cutover_date,
        pos_counts_from=counts.pos_counts_from,
        first_paired_on=d.first_paired_on,
        sr_sales_until=d.sr_sales_until,
        can_set=refusal is None,
        cannot_set_es=None if refusal is None else refusal.message_es,
        warning_es=counts.warning_es,
    )
