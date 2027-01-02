"""TM-176: what the orders and shifts read routes read, as the backend (contract 03 section 3,
"Orders and shifts", and `GET /v1/pos/shifts/{id}/report`).

Every query runs as `service_role` in a transaction the route opened, and takes the tenant and the
locations the caller may see (`locations`) as arguments: the document builders
(`app.pos_*_document`) do not filter by location, these queries do. A device passes its own
location; a person the locations row-level security showed them. Something outside them is not
there (`None`), as another tenant's row.

The shift report is read in one statement, so the shift, its orders, its cash movements and the
location's shifts around it are one moment even under read committed, and summed by
`tamal_pos_core.shift_report`: the numbers are the stored documents' own centavos, never
recomputed here.

People are named by first name only (`short_names`), never by their whole name.
"""

import datetime as dt
import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from pydantic import BaseModel, ValidationError

from mermia_api.pos.drawer_sql import REACH, in_reach, may_take
from tamal_contracts.pos import (
    CashMovement,
    Order,
    OrderEventKind,
    OrderStatus,
    OrderSummary,
    PaymentMethod,
    Shift,
    ShiftReport,
    ShiftStatus,
    SyncFlag,
)
from tamal_pos_core.corte_detail import case_people
from tamal_pos_core.corte_discounts import discount_people
from tamal_pos_core.corte_walkouts import walkout_items
from tamal_pos_core.dish_refund import REFUND_REACH_DAYS
from tamal_pos_core.moved_sales import Receipts, StoredEnd
from tamal_pos_core.recount_pin import recount_people
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.table_cash import CROSS_HELD_BY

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

# What `tamal_pos_core.shift_report` needs of one shift (contract 03 section 5.5, v0.10), a
# superset it decides on: the location's orders (1) with a payment into the shift, or into a
# closed shift of its register (`device_id`) taken after that one's close and by this one's
# (its drawer may be this one, `tamal_pos_core.drawer_of`, review R2-M1: while this one was
# open, or since v0.23 before it opened, as the first shift opened after it, #410), (2) with no
# payment into a shift of the location (none at all, or only strays, #379), or with a reopen (it
# may have first ended with none, and been paid after, review M1 of #377), of a business date at
# most a day from the shift's on either side (`NO_PAYMENT_DAYS`, #378): whether one ended while
# the shift was open, and on which device, is decided in Python from its first end, (3) of its
# business date with a live payment that names no shift of the location (#292); the shift's cash
# movements; and the location's other shifts that were open while it was, of a business date at
# most `NEXT_DRAWER_REACH` days from its own (a shift that may take an order of (2) instead, or
# a later-opened drawer of the register that may win a late payment), or that those
# orders' payments name, or that opened on its register after its close and were not closed
# before some payment taken into it after its close (the drawer of such a payment: open then,
# or since v0.23 the first opened after it, `drawer_sql.may_take`; likewise for the `late`
# payments into another closed shift). The register's next drawer is looked for
# up to two open days of business date forward from the closed shift (and back from the drawer),
# as `drawer_of` decides (`tamal_pos_core.shifts.NEXT_DRAWER_DAYS`, #385; open days by the
# location's `closed_weekdays`, carried as `s.week`, since v0.19, #410: `drawer_sql.in_reach`,
# inside a range of `NEXT_DRAWER_REACH` days; `test_drawer_bound.py` pins the two). The same goes
# for another register's closed shift that a payment of these orders names and that was paid
# after its close: its next shifts are loaded too, so a `paid` row of `after_close` names the
# drawer `drawer_of` picks (#408). The shifts open while this one was are read from
# `NEXT_DRAWER_REACH` days on either side, so a later-opened drawer that may win is there. So a
# shift left open for days reads only the days around its own. Each branch of `candidate` uses
# an index: `pos_payment (tenant_id,
# shift_id)`, `pos_order (tenant_id, location_id, business_date)`, `pos_shift (tenant_id,
# location_id, business_date)`.
# `late` is `materialized` (#434): its one caller is an `exists` inside an `or` that reads each
# shift row `z` of the location, and Postgres folds a CTE with one caller into it, so it re-ran
# the whole `ours` pipeline for every shift row (1,500 shifts at one location: 1.4 s, now 13 ms).
# Moved sales (#383, contract v0.17): of a closed shift, also (4) the location's orders of a
# business date at most a day from its own (rule 2's reach) with an end stored by the shift's
# close (`close_received_at`: else it was in no report at the count; an end event, or since #466
# `closed_at`/`cancelled_at`, `end_received_at`) and a payment, a payment's shift or an end or
# reopen event stored after it, or (#476) a change of its end columns stored after it: only such
# a fact can move a sale after the count; and the shifts open at any end of those orders (`ends`:
# their end events and their `closed_at` and `cancelled_at`, now and as `end_history` kept them,
# within a day of the order's business date), so the shift a moved sale went to, or came from,
# is the one rule 2 picks. The answer carries when the database first stored each payment, end
# or reopen event of the orders and each shift read (`created_at`, one clock), each order's
# `end_received_at` (#466) and `end_history` (#476), and the shift's `close_received_at`, for
# `tamal_pos_core.moved_sales`. #1824 (proposed, replaces #1489's orders reversed on this
# register): also the orders with a waiter's cash at the table that this shift's receipts of
# another open shift's cash cover (`pos_cash_movement (tenant_id, shift_id)`, then the payment
# by id): this drawer gives back what it received of the reversed ones, after the live ones
# those receipts name (reviews round 4: so the live ones, often on other bills, are read too)
# (`tamal_pos_core.reverted_received_here`); only the waiter's the receipt names, and none a held
# receipt names (security review round 5: nothing else counts there, and each costs a read).
# TODO: #1832 bound it by the named shift's business date too.
# #1560: also when the database stored the reversal each of the orders' payments holds
# (`reversal_received_at`): since #1824 (review round 2) one stored after this shift's close
# gives nothing back (`shifts.late_reversals`).
# And (#472) which of the orders' sales facts count no ticket
# (`sale_ticket.voids_only`): a cleared merge whose lines count in another order is no ticket in
# the report either, as in the day's sales.
# #1679 (proposed): also the location's orders of a business date up to `REFUND_REACH_DAYS`
# before the shift's (and a day after) with a dish refund (`dish_refunded`) whose `shift_id` is
# this shift, or a closed shift of its register the refund came after (its drawer may be this
# one, `shifts.drawer_at`): `tamal_pos_core.dish_refunds_of` decides. `near` then holds the
# shift each refund of those orders names, and (skeptic review round 1) for one made after that
# shift's close the register's shifts that may be its drawer (`dish_refunds`, as `late` does for
# payments), so this drawer and the named one agree on where the cash left.
# TODO: #1699 keep one `dish_refunds` row per named shift and time window, so `near` stays bounded.
# #1822 (proposed, "mesas-abiertas"): also the location's orders that may be open at the corte's
# cut (`tamal_pos_core.open_orders` decides): opened by the shift's close (or any time while it is
# open), not merged away, and open now (`pos_order_open_idx`) or, of a closed shift, of a business
# date in `REACH` days before it to a day after and ended after its close or ever reopened (a
# reopened bill closed again keeps its first `closed_at`, so only its events tell whether it was
# open at the cut). "Opened by" is to the
# millisecond, as `instant_ms` compares (an order opened later in the close's millisecond is
# open at the cut). Residual: a table opened more than `REACH` days before a corte and closed
# after its cut is not read here, while a tablet that still holds it lists it. "Open now" has no
# date bound, as the snapshot's (`app.pos_snapshot_documents`) has none: a table left open for days
# is still open, and the tablet counts it from the snapshot. The cut is the shift's close as the
# register stamped it, and orders' times are their devices' own: a clock that is off can put a
# table on the other side of the cut, which moves money between the two "Cobros" lines and the
# list, never the drawer's sums.
_CROSS_HELD = ", ".join(f"'{flag.value}'" for flag in sorted(CROSS_HELD_BY))
"""#1824 (security review round 5): a held receipt of another shift's cash gives nothing back
(`cross_stands`), so the read skips the bills it names."""
_ENDS_CHANGED_AFTER = """exists (select 1 from jsonb_array_elements(o.end_history) h
                    where (h ->> 'received')::timestamptz > s.close_received_at)"""
_SHIFT_REPORT = f"""
with s as (
  select s.*, l.closed_weekdays as week from public.pos_shift s
  join public.location l on l.tenant_id = s.tenant_id and l.id = s.location_id
  where s.tenant_id = %(tenant)s and s.id = %(id)s and s.location_id = any(%(locations)s)
), candidate as (
  select y.order_id as id from public.pos_payment y join s on y.tenant_id = s.tenant_id
  where y.shift_id = s.id
  union
  select y.order_id from public.pos_shift z join s on z.tenant_id = s.tenant_id
  join public.pos_payment y on y.tenant_id = z.tenant_id and y.shift_id = z.id
  where z.location_id = s.location_id and z.device_id = s.device_id and z.id <> s.id
    and z.business_date between s.business_date - {REACH} and s.business_date
    and {in_reach("z.business_date", "s.business_date", "s.week")}
    and z.closed_at is not null and y.created_at_device > z.closed_at
    and y.created_at_device <= coalesce(s.closed_at, 'infinity'::timestamptz)
  union
  select o.id from public.pos_order o join s on o.tenant_id = s.tenant_id
  where o.location_id = s.location_id
    and o.business_date between s.business_date - 1 and s.business_date + 1
    and (not exists (select 1 from public.pos_payment y
                     join public.pos_shift z on z.tenant_id = y.tenant_id and z.id = y.shift_id
                     where y.tenant_id = o.tenant_id and y.order_id = o.id
                       and z.location_id = o.location_id)
         or exists (select 1 from public.pos_order_event e
                    where e.tenant_id = o.tenant_id and e.order_id = o.id
                      and e.kind = 'reopened'))
  union
  select o.id from public.pos_order o join s on o.tenant_id = s.tenant_id
  join public.pos_payment y on y.tenant_id = o.tenant_id and y.order_id = o.id
  join public.pos_cash_movement m on m.tenant_id = s.tenant_id and m.shift_id = s.id
  where o.location_id = s.location_id and m.location_id = s.location_id
    and m.kind = 'cash_in' and m.from_shift_id is not null
    and m.covers_payment_ids is not null and y.id = any(m.covers_payment_ids)
    and y.at_table and y.created_by = m.from_staff_id
    and not (m.flags && array[{_CROSS_HELD}]::text[])
  union
  select o.id from public.pos_order o join s on o.tenant_id = s.tenant_id
  where o.location_id = s.location_id
    and o.business_date between s.business_date - {REFUND_REACH_DAYS} and s.business_date + 1
    and exists (select 1 from public.pos_order_event e
                join public.pos_shift z on z.tenant_id = e.tenant_id
                  and z.id::text = e.data ->> 'shift_id'
                where e.tenant_id = o.tenant_id and e.order_id = o.id
                  and e.kind = 'dish_refunded'
                  and z.location_id = s.location_id and z.device_id = s.device_id
                  and (z.id = s.id or (z.closed_at is not null and e.at > z.closed_at)))
  union
  select o.id from public.pos_order o join s on o.tenant_id = s.tenant_id
  where o.location_id = s.location_id and o.business_date = s.business_date
    and exists (select 1 from public.pos_payment y
                where y.tenant_id = o.tenant_id and y.order_id = o.id and y.reversal_at is null
                  and not exists (select 1 from public.pos_shift z
                                  where z.tenant_id = o.tenant_id
                                    and z.location_id = o.location_id and z.id = y.shift_id))
  union
  select o.id from public.pos_order o join s on o.tenant_id = s.tenant_id
  where s.close_received_at is not null and o.location_id = s.location_id
    and o.business_date between s.business_date - 1 and s.business_date + 1
    and (o.end_received_at <= s.close_received_at
         or exists (select 1 from public.pos_order_event k
                    where k.tenant_id = o.tenant_id and k.order_id = o.id
                      and k.kind in ('closed', 'cancelled')
                      and k.created_at <= s.close_received_at))
    and (exists (select 1 from public.pos_payment y
                 left join public.pos_shift z on z.tenant_id = y.tenant_id and z.id = y.shift_id
                 where y.tenant_id = o.tenant_id and y.order_id = o.id
                   and (y.created_at > s.close_received_at or z.created_at > s.close_received_at))
         or exists (select 1 from public.pos_order_event e
                    where e.tenant_id = o.tenant_id and e.order_id = o.id
                      and e.kind in ('closed', 'cancelled', 'reopened')
                      and e.created_at > s.close_received_at)
         or {_ENDS_CHANGED_AFTER})
  union
  select o.id from public.pos_order o join s on o.tenant_id = s.tenant_id
  where o.location_id = s.location_id and o.merged_into_order_id is null
    and o.opened_at < coalesce(date_trunc('milliseconds', s.closed_at) + interval '1 millisecond',
                               'infinity'::timestamptz)
    and (o.status = 'open'
         or (s.closed_at is not null
             and o.business_date between s.business_date - {REACH} and s.business_date + 1
             and (coalesce(o.closed_at, o.cancelled_at) > s.closed_at or o.reopen_count > 0)))
), ours as (
  select o.tenant_id, o.id, o.business_date, o.end_received_at, o.closed_at, o.cancelled_at,
         o.end_history
  from public.pos_order o join s on o.tenant_id = s.tenant_id
  where o.id in (select id from candidate) and o.location_id = s.location_id
), ends as materialized (
  select o.business_date, x.at from s join ours o on o.tenant_id = s.tenant_id
  cross join lateral (
    select e.at from public.pos_order_event e
    where e.tenant_id = o.tenant_id and e.order_id = o.id and e.kind in ('closed', 'cancelled')
    union all select o.closed_at where o.closed_at is not null
    union all select o.cancelled_at where o.cancelled_at is not null
    union all select (h ->> f)::timestamptz
              from jsonb_array_elements(o.end_history) h
              cross join unnest(array['closed_at', 'cancelled_at']) f
              where h ->> f is not null) x
  where s.close_received_at is not null
    and (o.end_received_at <= s.close_received_at
         or exists (select 1 from public.pos_order_event k
                    where k.tenant_id = o.tenant_id and k.order_id = o.id
                      and k.kind in ('closed', 'cancelled')
                      and k.created_at <= s.close_received_at))
    and (exists (select 1 from public.pos_payment y
                 left join public.pos_shift z on z.tenant_id = y.tenant_id and z.id = y.shift_id
                 where y.tenant_id = o.tenant_id and y.order_id = o.id
                   and (y.created_at > s.close_received_at or z.created_at > s.close_received_at))
         or exists (select 1 from public.pos_order_event x
                    where x.tenant_id = o.tenant_id and x.order_id = o.id
                      and x.kind in ('closed', 'cancelled', 'reopened')
                      and x.created_at > s.close_received_at)
         or {_ENDS_CHANGED_AFTER})
), late as materialized (
  select n.device_id, n.business_date, y.created_at_device as taken
  from s join ours o on o.tenant_id = s.tenant_id
  join public.pos_payment y on y.tenant_id = o.tenant_id and y.order_id = o.id
  join public.pos_shift n on n.tenant_id = y.tenant_id and n.id = y.shift_id
  where n.location_id = s.location_id and n.id <> s.id and n.closed_at is not null
    and y.created_at_device > n.closed_at
), dish_refunds as materialized (
  select n.id, n.device_id, n.business_date, e.at, n.closed_at
  from ours o join public.pos_order_event e on e.tenant_id = o.tenant_id and e.order_id = o.id
  join s on s.tenant_id = o.tenant_id
  join public.pos_shift n on n.tenant_id = e.tenant_id and n.id::text = e.data ->> 'shift_id'
  where e.kind = 'dish_refunded' and n.location_id = s.location_id
), near as materialized (
  select z.tenant_id, z.id, z.created_at from s join public.pos_shift z on z.tenant_id = s.tenant_id
  where z.location_id = s.location_id and z.id <> s.id
    and ((z.opened_at <= coalesce(s.closed_at, 'infinity'::timestamptz)
          and coalesce(z.closed_at, 'infinity'::timestamptz) >= s.opened_at
          and z.business_date between s.business_date - {REACH} and s.business_date + {REACH})
         or z.id in (select y.shift_id from public.pos_payment y
                     join ours o on y.tenant_id = o.tenant_id and y.order_id = o.id)
         or z.id in (select r.id from dish_refunds r)
         or exists (select 1 from dish_refunds r
                    where r.closed_at is not null and r.at > r.closed_at
                      and r.device_id = z.device_id
                      and {in_reach("r.business_date", "z.business_date", "s.week")}
                      and {may_take("z", "r.at")})
         or exists (select 1 from late l
                    where l.device_id = z.device_id
                      and {in_reach("l.business_date", "z.business_date", "s.week")}
                      and {may_take("z", "l.taken")})
         or (z.device_id = s.device_id and z.opened_at > s.closed_at
             and z.business_date between s.business_date and s.business_date + {REACH}
             and {in_reach("s.business_date", "z.business_date", "s.week")}
             and exists (select 1 from public.pos_payment y
                         where y.tenant_id = s.tenant_id and y.shift_id = s.id
                           and y.created_at_device > s.closed_at
                           and {may_take("z", "y.created_at_device")}))
         or exists (select 1 from ends n
                    where z.opened_at <= n.at
                      and (z.closed_at is null or n.at <= z.closed_at)
                      and z.business_date between n.business_date - 1 and n.business_date + 1))
)
select s.id, l.name, app.pos_shift_document(s.tenant_id, s.id)::text,
       array(select app.pos_order_document(o.tenant_id, o.id)::text from ours o order by o.id),
       array(select app.pos_cash_movement_document(m.tenant_id, m.id)::text
             from public.pos_cash_movement m
             where m.tenant_id = s.tenant_id and m.location_id = s.location_id
               and m.shift_id = s.id
             order by m.created_at_device, m.id)
       -- #1487: a later shift's receipt of what this one's close left, and its corrections
       || array(select app.pos_cash_movement_document(m.tenant_id, m.id)::text
                from public.pos_cash_movement m
                where m.tenant_id = s.tenant_id and m.location_id = s.location_id
                  and m.shift_id <> s.id
                  and (m.from_shift_id = s.id
                       or m.corrects_id in (select r.id from public.pos_cash_movement r
                                            where r.tenant_id = s.tenant_id
                                              and r.from_shift_id = s.id))
                order by m.created_at_device, m.id),
       array(select app.pos_shift_document(z.tenant_id, z.id)::text from near z order by z.id),
       s.close_received_at,
       (select coalesce(jsonb_object_agg(y.id, y.created_at), '{{}}')::text from ours o
        join public.pos_payment y on y.tenant_id = o.tenant_id and y.order_id = o.id),
       (select coalesce(jsonb_object_agg(e.id, e.created_at), '{{}}')::text from ours o
        join public.pos_order_event e on e.tenant_id = o.tenant_id and e.order_id = o.id
        where e.kind in ('closed', 'cancelled', 'reopened')),
       (select jsonb_object_agg(f.id, f.created_at)::text from (
          select z.id, z.created_at from near z union all select s.id, s.created_at) f),
       s.week,
       array(select o.id from ours o
             join public.sale_ticket t on t.tenant_id = o.tenant_id
              and t.id = app.pos_sales_fact_id(o.tenant_id, 'order', o.id)
             where t.voids_only order by o.id),
       (select coalesce(jsonb_object_agg(o.id, o.end_received_at), '{{}}')::text from ours o
        where o.end_received_at is not null),
       (select coalesce(jsonb_object_agg(o.id, o.end_history), '{{}}')::text from ours o
        where jsonb_array_length(o.end_history) > 0),
       (select coalesce(jsonb_object_agg(y.id, y.reversal_received_at), '{{}}')::text from ours o
        join public.pos_payment y on y.tenant_id = o.tenant_id and y.order_id = o.id
        where y.reversal_received_at is not null),
       -- #1632: whether its waiters collect, and other drawers' payouts of its orders' tips
       l.waiters_collect,
       array(select app.pos_cash_movement_document(m.tenant_id, m.id)::text
             from public.pos_cash_movement m
             where m.tenant_id = s.tenant_id and m.location_id = s.location_id
               and m.kind = 'tip_payout' and m.shift_id <> s.id
               and m.covers_payment_ids && array(
                 select y.id from ours o
                 join public.pos_payment y on y.tenant_id = o.tenant_id and y.order_id = o.id)
             order by m.id)
from s
join public.location l on l.tenant_id = s.tenant_id and l.id = s.location_id"""


def _stored(text: str) -> dict[UUID, dt.datetime]:
    """A `{id: when the database first stored it}` map of the shift report read (#383)."""
    return {UUID(k): dt.datetime.fromisoformat(v) for k, v in json.loads(text).items()}


def _when(text: str | None) -> dt.datetime | None:
    return None if text is None else dt.datetime.fromisoformat(text)


def _end_history(text: str) -> dict[UUID, list[StoredEnd]]:
    """`pos_order.end_history` of each order of the read, by order id (#476). An order whose
    history cannot be read (only the trigger writes it) is logged and left out: it is read with
    its columns as they are now, and the report still answers."""
    found: dict[UUID, list[StoredEnd]] = {}
    for k, entries in json.loads(text).items():
        try:
            found[UUID(k)] = [
                StoredEnd(
                    received=dt.datetime.fromisoformat(entry["received"]),
                    status=OrderStatus(entry["status"]),
                    closed_at=_when(entry["closed_at"]),
                    cancelled_at=_when(entry["cancelled_at"]),
                )
                for entry in entries
            ]
        except (KeyError, TypeError, ValueError):
            log.error("pos reads: order %s has an end history outside its form", k)
    return found


def read_shift_report(
    conn: Conn, tenant: UUID, shift_id: UUID, locations: Sequence[UUID]
) -> ShiftReport | None:
    """The report of a shift of `locations`, or None. Only the shift's own location's orders are
    read; another location's order that pays into the shift is in no number (#292)."""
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
    others = [z for text in row[5] if (z := _parsed(Shift, "near shift " + str(row[0]), text))]
    # #1632: other drawers' payouts of its orders' tips
    payouts = [
        m for text in row[16] if (m := _parsed(CashMovement, "payout of " + str(row[0]), text))
    ]
    people = {shift.opened_by, *(m.created_by for m in movements)}
    # TODO: #2302 name the waiters owed tips (TM-2298 `tips_owed_by_waiter`), with a DB test
    # #1592: the waiter of each payout, so a tip paid and then reversed is listed by her name;
    # #2063: and of each receipt and write-off of her cash, and who took cash at the table
    people |= {m.from_staff_id for m in [*movements, *payouts] if m.from_staff_id is not None}
    people |= {pay.created_by for o in orders for pay in o.payments if pay.at_table}
    people |= {m.authorized_by for m in movements if m.authorized_by is not None}
    people |= {z.opened_by for z in others}  # the other side of a moved sale (#383)
    # who gave and who allowed each courtesy (#847) and each other discount (#1800) the corte lists
    people |= discount_people(orders)
    # who entered each `qr` payment in review (#950)
    # TODO: #954 a database test of the names once the database knows `qr` (#871)
    people |= {
        pay.created_by
        for o in orders
        if SyncFlag.device_qr_fact in o.flags
        for pay in o.payments
        if pay.method is PaymentMethod.qr
    }
    people |= case_people(orders)  # #1686: each void, remake and reversed payment the corte lists
    # #1679: the manager who allowed each dish refund the corte lists
    people |= {
        e.authorized_by
        for o in orders
        for e in o.events
        if e.kind is OrderEventKind.dish_refunded and e.authorized_by is not None
    }
    # #1994: the waiter and the manager of each walkout the corte lists
    for walk in walkout_items(orders):
        people.add(walk.waiter_id)
        if walk.authorized_by is not None:
            people.add(walk.authorized_by)
    if shift.close is not None:
        people.add(shift.close.by)
    people |= recount_people(shift)  # #175: who counted again, and who allowed it
    receipts = Receipts(
        payments=_stored(row[7]),
        events=_stored(row[8]),
        shifts=_stored(row[9]),
        closes={} if row[6] is None else {shift.id: row[6]},
        ends=_stored(row[12]),
        end_columns=_end_history(row[13]),
        reversals=_stored(row[14]),
    )
    return shift_report(
        shift,
        orders,
        movements,
        location_name=row[1],
        names=staff_names(conn, tenant, sorted(people)),
        shifts=others,
        receipts=receipts,
        closed_weekdays=row[10],
        voids_only=row[11],
        # #1632: tips owed to waiters only where they collect; payouts of other drawers
        waiters_collect=bool(row[15]),
        tip_payouts=payouts,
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
    table: UUID | None = None
    """Orders at this table (contract v0.9, #176)."""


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
  and (%(table)s::uuid is null or o.table_id = %(table)s::uuid)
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
    # TODO: #1840 leave out a "Cambiar extras" that kept or raised the price (contract 5.21).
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
            "table": where.table,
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
    counted_only: bool = False  # #1743: an open shift's float is only for `pos.reopen`
    # #2000: only the shifts these staff rows opened (a cashier's own cortes); None: anyone's
    opened_by: tuple[UUID, ...] | None = None


_SHIFTS = """
select s.id, app.pos_shift_document(s.tenant_id, s.id)::text
from public.pos_shift s
where s.tenant_id = %(tenant)s and s.location_id = any(%(locations)s) and s.id > %(after)s
  and (%(start)s::date is null or s.business_date >= %(start)s::date)
  and (%(end)s::date is null or s.business_date <= %(end)s::date)
  and (%(status)s::text is null or s.status::text = %(status)s::text)
  and not (%(counted_only)s and s.status = 'open')
  and (%(anyone)s or s.opened_by = any(%(opened_by)s::uuid[]))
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
            "counted_only": where.counted_only,
            "anyone": where.opened_by is None,
            "opened_by": list(where.opened_by or ()),
            "limit": limit,
        },
    ).fetchall()
    return [s for r in rows if (s := _parsed(Shift, r[0], r[1]))]
