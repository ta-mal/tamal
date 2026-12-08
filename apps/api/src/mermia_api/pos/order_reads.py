"""TM-176: what the orders and shifts read routes read, as the backend (contract 03 section 3,
"Orders and shifts", and `GET /v1/pos/shifts/{id}/report`).

Every query runs as `service_role` in a transaction the route opened, and takes the tenant and the
locations the caller may see (`locations`) as arguments: the document builders
(`app.pos_*_document`) do not filter by location, these queries do. A device passes its own
location; a person the locations row-level security showed them. Something outside them is not
there (`None`), as another tenant's row.

The shift report is read in one statement, so the shift, its orders and its cash movements are one
moment even under read committed, and summed by `tamal_pos_core.shift_report`: the numbers are
the stored documents' own centavos, never recomputed here.

People are named by first name only (`short_names`), never by their whole name.
"""

import datetime as dt
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from pydantic import BaseModel, ValidationError

from tamal_contracts.pos import (
    CashMovement,
    Order,
    OrderStatus,
    OrderSummary,
    Shift,
    ShiftReport,
    ShiftStatus,
)
from tamal_pos_core.shift_report import shift_report

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]


def _parsed[T: BaseModel](model: type[T], doc_id: object, text: str | None) -> T | None:
    """A stored document, or None (logged) when it is outside the contract: stored before a limit
    of contract section 4 existed (`documents.Reader` does the same)."""
    if text is None:
        return None
    try:
        return model.model_validate_json(text)
    except ValidationError:
        log.error("pos reads: stored %s %s is outside the contract", model.__name__, doc_id)
        return None


# Names ---------------------------------------------------------------------------------------


def short_names(display: Mapping[UUID, str]) -> dict[UUID, str]:
    """`app.staff_names`'s rule, over the people of one answer: the first word of the name; with
    the second word's initial when two of them share a first word; a number in id order when the
    label still repeats. A blank name is left out."""
    words = {who: name.split() for who, name in display.items() if name.split()}
    firsts: dict[str, int] = {}
    for w in words.values():
        firsts[w[0]] = firsts.get(w[0], 0) + 1
    labels = {
        who: f"{w[0]} {w[1][0].upper()}." if firsts[w[0]] > 1 and len(w) > 1 else w[0]
        for who, w in words.items()
    }
    seen: dict[str, int] = {}
    names: dict[UUID, str] = {}
    for who in sorted(labels):
        label = labels[who]
        seen[label] = seen.get(label, 0) + 1
        names[who] = label if seen[label] == 1 else f"{label} ({seen[label]})"
    return names


def staff_names(conn: Conn, tenant: UUID, people: Sequence[UUID]) -> dict[UUID, str]:
    """The tenant's people among `people`, by first name. A staff id a device sent that is not the
    tenant's is not looked up anywhere else."""
    rows = conn.execute(
        "select id, display_name from public.staff where tenant_id = %s and id = any(%s)",
        (tenant, list(people)),
    ).fetchall()
    return short_names({row[0]: row[1] for row in rows})


# The shift report ----------------------------------------------------------------------------

_SHIFT_REPORT = """
select s.id, l.name, app.pos_shift_document(s.tenant_id, s.id)::text,
       array(select app.pos_order_document(o.tenant_id, o.id)::text
             from public.pos_order o
             where o.tenant_id = s.tenant_id and o.location_id = s.location_id
               and exists (select 1 from public.pos_payment y
                           where y.tenant_id = o.tenant_id and y.order_id = o.id
                             and y.location_id = s.location_id and y.shift_id = s.id)
             order by o.id),
       array(select app.pos_cash_movement_document(m.tenant_id, m.id)::text
             from public.pos_cash_movement m
             where m.tenant_id = s.tenant_id and m.location_id = s.location_id
               and m.shift_id = s.id
             order by m.created_at_device, m.id)
from public.pos_shift s
join public.location l on l.tenant_id = s.tenant_id and l.id = s.location_id
where s.tenant_id = %(tenant)s and s.id = %(id)s and s.location_id = any(%(locations)s)"""


def read_shift_report(
    conn: Conn, tenant: UUID, shift_id: UUID, locations: Sequence[UUID]
) -> ShiftReport | None:
    """The report of a shift of `locations`, or None. Only payments of the shift's own location
    are read (#292).
    TODO: #292 list the location's payments that name no shift of the location (a contract
    field, `handoffs/shift-report.md`)."""
    row = conn.execute(
        _SHIFT_REPORT, {"tenant": tenant, "id": shift_id, "locations": list(locations)}
    ).fetchone()
    if row is None:
        return None
    shift = _parsed(Shift, row[0], row[2])
    if shift is None:
        return None
    orders = [o for text in row[3] if (o := _parsed(Order, "of shift " + str(row[0]), text))]
    movements = [
        m for text in row[4] if (m := _parsed(CashMovement, "of shift " + str(row[0]), text))
    ]
    people = {shift.opened_by, *(m.created_by for m in movements)}
    people |= {m.authorized_by for m in movements if m.authorized_by is not None}
    if shift.close is not None:
        people.add(shift.close.by)
    return shift_report(
        shift,
        orders,
        movements,
        location_name=row[1],
        names=staff_names(conn, tenant, sorted(people)),
    )


# Orders --------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class OrderFilter:
    """Narrows the order list; the location is the caller's `locations`, narrowed by the route."""

    start: dt.date | None = None
    end: dt.date | None = None
    status: OrderStatus | None = None
    staff: UUID | None = None
    """Orders this person opened or that are assigned to them."""
    flagged: bool | None = None


_ORDERS = """
select o.id, o.location_id, o.business_date, o.folio, o.channel::text, o.table_label,
       o.status::text, o.assigned_to, o.opened_at, o.closed_at, o.total, o.tip,
       (select count(*) from public.pos_order_line l
        where l.tenant_id = o.tenant_id and l.order_id = o.id
          and l.void_at is not null and l.sent_at is not null),
       o.discount_total > 0, o.reopen_count, o.flags
from public.pos_order o
where o.tenant_id = %(tenant)s and o.location_id = any(%(locations)s) and o.id > %(after)s
  and (%(start)s::date is null or o.business_date >= %(start)s::date)
  and (%(end)s::date is null or o.business_date <= %(end)s::date)
  and (%(status)s::text is null or o.status::text = %(status)s::text)
  and (%(staff)s::uuid is null or o.assigned_to = %(staff)s::uuid
       or o.opened_by = %(staff)s::uuid)
  and (%(flagged)s::boolean is null or (o.flags <> '{}') = %(flagged)s::boolean)
order by o.id
limit %(limit)s"""


def order_rows(
    conn: Conn,
    tenant: UUID,
    locations: Sequence[UUID],
    where: OrderFilter,
    after: UUID,
    limit: int,
) -> list[OrderSummary]:
    """Up to `limit` rows of the order list after the id `after`, by id. A void is a line voided
    after a station got it (contract 5.2), as `OrderSummary.voided_lines` counts it."""
    rows = conn.execute(
        _ORDERS,
        {
            "tenant": tenant,
            "locations": list(locations),
            "after": after,
            "start": where.start,
            "end": where.end,
            "status": None if where.status is None else where.status.value,
            "staff": where.staff,
            "flagged": where.flagged,
            "limit": limit,
        },
    ).fetchall()
    return [
        OrderSummary(
            id=r[0], location_id=r[1], business_date=r[2], folio=r[3], channel=r[4],
            table_label=r[5], status=r[6], assigned_to=r[7], opened_at=r[8], closed_at=r[9],
            total=r[10], tip=r[11], voided_lines=r[12], has_discount=r[13], reopen_count=r[14],
            flags=list(r[15]),
        )
        for r in rows
    ]  # fmt: skip


def read_order(conn: Conn, tenant: UUID, order_id: UUID, locations: Sequence[UUID]) -> Order | None:
    """The order as the server stores it, with its whole trail, if it is of `locations`."""
    row = conn.execute(
        """select app.pos_order_document(o.tenant_id, o.id)::text from public.pos_order o
           where o.tenant_id = %s and o.id = %s and o.location_id = any(%s)""",
        (tenant, order_id, list(locations)),
    ).fetchone()
    return None if row is None else _parsed(Order, order_id, row[0])


# Shifts --------------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ShiftFilter:
    """Narrows the shift list; the location is the caller's `locations`, as for orders."""

    start: dt.date | None = None
    end: dt.date | None = None
    status: ShiftStatus | None = None


_SHIFTS = """
select s.id, app.pos_shift_document(s.tenant_id, s.id)::text
from public.pos_shift s
where s.tenant_id = %(tenant)s and s.location_id = any(%(locations)s) and s.id > %(after)s
  and (%(start)s::date is null or s.business_date >= %(start)s::date)
  and (%(end)s::date is null or s.business_date <= %(end)s::date)
  and (%(status)s::text is null or s.status::text = %(status)s::text)
order by s.id
limit %(limit)s"""


def shift_rows(
    conn: Conn,
    tenant: UUID,
    locations: Sequence[UUID],
    where: ShiftFilter,
    after: UUID,
    limit: int,
) -> list[Shift]:
    """Up to `limit` shifts after the id `after`, by id. A document outside the contract is left
    out (logged), so a page may hold one fewer."""
    rows = conn.execute(
        _SHIFTS,
        {
            "tenant": tenant,
            "locations": list(locations),
            "after": after,
            "start": where.start,
            "end": where.end,
            "status": None if where.status is None else where.status.value,
            "limit": limit,
        },
    ).fetchall()
    return [s for r in rows if (s := _parsed(Shift, r[0], r[1]))]
