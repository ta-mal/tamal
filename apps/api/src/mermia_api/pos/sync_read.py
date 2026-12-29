"""TM-161: what `GET /v1/pos/snapshot` and `GET /v1/pos/sync/pull` read from the database.

docs/tamal/03-api-contract.md section 5.5; the SQL side is
`supabase/migrations/20261204090000_pos_sync_read.sql` and (TM-287)
`supabase/migrations/20261204200000_pos_sync_converge.sql`.

- `read_snapshot_scope`: which catalog rows and which documents a device at a location holds,
  and the cursor where that stands.
- `read_pull_page`: what changed after a cursor, each thing once at its last change, oldest
  first, at most `limit` things; catalog rows that left the location come back as deleted ids
  (tombstones). The cursor answered is the number of the last thing sent, never "now".

Both read in one read-only `repeatable read` transaction, so the head, the rows and the cursor are
one moment: a change that commits meanwhile waits for the next pull instead of being skipped.

Before that, both record the day (TM-287): `app.record_sync_day` records, in a short transaction
of its own, the menu items whose price or recipe a passed day changed at the location. Only the
first read of a location's day writes and takes the location's lock (it may wait for a push that
holds it); later ones read one row. The read then runs only if the day recorded is still the day
it reads with (else, a day turned in between, it records again), so whatever a device reads on
one day, every item the following days change is recorded above that read's head.

Give them a connection with no transaction open, as a role that may run the `app.pos_sync_*`
and `app.record_sync_day` functions (service_role). The device token decides `tenant_id` and
`location_id`; never take them from the request.

This module answers ids. `read_snapshot` and `read_pull` hand them to a `build` that turns them
into documents (`documents.Reader`) inside the same transaction; the routes are in
`mermia_api.v1.pos_sync`, which takes tenant and location only from the device token (the SQL
runs as service_role, so that is the only isolation) and maps `SyncDayBusy` to 503 with
Retry-After and P0002 (a location not in the tenant) to 404.
"""

import hashlib
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any, Final, Literal
from uuid import UUID

import psycopg
import psycopg.errors
from psycopg.pq import TransactionStatus

from mermia_api.pos.drawer_sql import REACH, in_reach, may_take
from tamal_contracts.sync import LEFT_SHIFTS_DAYS, LEFT_SHIFTS_OWED_MAX
from tamal_pos_core.table_cash import WRITE_OFF_HELD_BY

CatalogEntity = Literal[
    "menu_category", "menu_item", "modifier_group", "area", "table", "station", "staff"
]
SnapshotPart = Literal[
    "open_orders", "open_shifts", "shift_orders", "cash_movements", "payment_shifts", "left_shifts"
]

CATALOG_ENTITIES: Final[tuple[CatalogEntity, ...]] = (
    "menu_category",
    "menu_item",
    "modifier_group",
    "area",
    "table",
    "station",
    "staff",
)
SNAPSHOT_PARTS: Final[tuple[SnapshotPart, ...]] = (
    "open_orders",
    "open_shifts",
    "shift_orders",
    "cash_movements",
    "payment_shifts",
    "left_shifts",
)

# `left_shifts` (contract v0.94.0, #1487, proposed): the location's closed shifts whose close left
# a waiter's cash (`close_hand_ins_left` not empty), closed at most `LEFT_SHIFTS_DAYS` days before
# the server's clock (`tamal_pos_core.left_shifts`), and every receipt that names one of them
# (`from_shift_id`, `_LEFT_RECEIPTS`) with the corrections of those receipts (in the receiving
# shift, naming no closed shift: without one, a device that downloads a snapshot after the
# receiving shift closed reads the receipt's whole amount), sent in `cash_movements`
# (`tamal_pos_core.left_receipts`). Read in the snapshot's repeatable read transaction;
# `pos_cash_movement (tenant_id, from_shift_id)` and `(tenant_id, shift_id)` are indexed (a
# location's shifts are a few a day). Since v0.95.0 (#1496, proposed) an older closed shift is sent
# too while its left cash is not all received (`tamal_pos_core.left_owed`): an amount of
# `close_hand_ins_left` above what the receipts naming the shift for that waiter received, their
# corrections applied (those in the receipt's shift, the ones `_LEFT_RECEIPTS` sends and the only
# kind the app writes), never below 0; only the location's receipts count, as `_LEFT_RECEIPTS`
# sends (security review: `from_shift_id` has no foreign key). At most `LEFT_SHIFTS_OWED_MAX` of
# the older ones, the latest closed first. Since v0.96.0 (#1502, proposed) what a manager wrote off
# of it is owed no more (`tamal_pos_core.table_cash.written_off_after_close`: the location's
# write-offs naming it for that waiter, no correction applied, none the server flagged as not a
# manager's, `WRITE_OFF_HELD_BY`), so a shift all received or written off leaves the snapshot once
# older than `LEFT_SHIFTS_DAYS`. Only shifts whose close left cash are looked at, and the
# receipts and corrections by the indexed `(tenant_id, from_shift_id)` and `(tenant_id, shift_id)`.
# Since v0.98.0 (TM-1511, proposed) a receipt that covers payments (`covers_payment_ids`) is a
# cross receipt of at-table cash, not a receipt of a closed shift's left cash: `_RECEIVED` leaves it
# out, and the receipts naming an open shift are sent in `cash_movements` too (with their
# corrections), since the open shift's report counts them as received
# (`tamal_pos_core.table_cash.is_cross_receipt`).
# #1527: a receipt, or a correction of one, the server flagged as not a manager's
# (`WRITE_OFF_HELD_BY`) receives nothing (`tamal_pos_core.table_cash.received_after_close`).
_HELD = ", ".join(f"'{flag.value}'" for flag in sorted(WRITE_OFF_HELD_BY))
_RECEIVED = f"""greatest(0, coalesce((
        select sum(m.amount + coalesce((
                 select sum(c.amount) from public.pos_cash_movement c
                 where c.tenant_id = m.tenant_id and c.shift_id = m.shift_id
                   and c.corrects_id = m.id and c.kind = 'correction'
                   and not (c.flags && array[{_HELD}]::text[])), 0))
        from public.pos_cash_movement m
        where m.tenant_id = z.tenant_id and m.location_id = z.location_id
          and m.from_shift_id = z.id and m.kind = 'cash_in' and m.covers_payment_ids is null
          and not (m.flags && array[{_HELD}]::text[])
          and m.from_staff_id = (h ->> 'staff_id')::uuid), 0))"""
_WRITTEN_OFF = f"""coalesce((
        select sum(m.amount) from public.pos_cash_movement m
        where m.tenant_id = z.tenant_id and m.location_id = z.location_id
          and m.from_shift_id = z.id and m.kind = 'write_off'
          and not (m.flags && array[{_HELD}]::text[])
          and m.from_staff_id = (h ->> 'staff_id')::uuid), 0)"""
# Since v0.100.0 (#1521, proposed, "como-el-corte"): what the close left with her is read as the
# corte reads it now (`tamal_pos_core.left_cash.left_pending`) when the close lists her payments
# (`HandInLeft.payments`): the listed worth, less the worth of those the location's standing
# receipts of her cash in other shifts cover (`is_cross_receipt`, none of `CROSS_HELD_BY`), plus
# what those receipts, their standing corrections in the receipt's shift applied (as
# `_LEFT_RECEIPTS` sends them), fell short of and what the shift's own receipts fell short of
# (`short`), less what the own ones received above theirs (`spare`). A close from before v0.100.0
# leaves its `amount`.
_AWAY = f"""m.tenant_id = z.tenant_id and m.location_id = z.location_id
          and m.from_shift_id = z.id and m.shift_id <> z.id and m.kind = 'cash_in'
          and m.covers_payment_ids is not null
          and not (m.flags && array[{_HELD}]::text[])
          and m.from_staff_id = (h ->> 'staff_id')::uuid"""
_AWAY_FIX = f"""c.tenant_id = m.tenant_id and c.shift_id = m.shift_id
                   and c.corrects_id = m.id and c.kind = 'correction'
                   and not (c.flags && array[{_HELD}]::text[])"""
# TODO: #1529 a receipt's corrected total no lower than 0
_AWAY_NAMED = f"""coalesce((
        select sum(m.amount + coalesce((
                 select sum(c.amount) from public.pos_cash_movement c
                 where {_AWAY_FIX}), 0))
        from public.pos_cash_movement m where {_AWAY}), 0)"""
# Security review: never more than the close said plus what such corrections lowered, and a close
# that says more than its payments and `short` could make is read by its `amount`.
_AWAY_LOWERED = f"""coalesce((
        select sum(-c.amount) from public.pos_cash_movement m
        join public.pos_cash_movement c on {_AWAY_FIX}
        where {_AWAY} and c.amount < 0), 0)"""
_AWAY_WORTH = f"""coalesce((
        select sum((x ->> 'amount')::bigint) from jsonb_array_elements(h -> 'payments') x
        where exists (
          select 1 from public.pos_cash_movement m
          where {_AWAY} and m.covers_payment_ids @> array[(x ->> 'payment_id')::uuid])), 0)"""
_LISTED = """coalesce((
        select sum((x ->> 'amount')::bigint) from jsonb_array_elements(h -> 'payments') x), 0)"""
_GAP = f"({_AWAY_WORTH} - {_AWAY_NAMED})"
_LEFT_NOW = f"""(case when jsonb_typeof(h -> 'payments') is distinct from 'array'
          then (h ->> 'amount')::bigint
        when (h ->> 'amount')::bigint > {_LISTED} + coalesce((h ->> 'short')::bigint, 0)
          then (h ->> 'amount')::bigint
        else greatest(0, least((h ->> 'amount')::bigint + {_AWAY_LOWERED},
          {_LISTED} - {_AWAY_WORTH} + greatest(0,
          coalesce((h ->> 'short')::bigint, 0) + {_GAP}
          - least(coalesce((h ->> 'spare')::bigint, 0), greatest(0, {_GAP}))))) end)"""
_LEFT_SHIFTS = f"""
with z as (
  select z.id, z.closed_at, z.close_hand_ins_left, z.tenant_id, z.location_id
  from public.pos_shift z
  where z.tenant_id = %(tenant)s and z.location_id = %(location)s and z.status = 'closed'
    and jsonb_typeof(z.close_hand_ins_left) = 'array'
    and jsonb_array_length(z.close_hand_ins_left) > 0
), recent as (
  select z.id from z where z.closed_at >= now() - interval '{LEFT_SHIFTS_DAYS} days'
), owed as (
  select z.id from z
  where z.closed_at < now() - interval '{LEFT_SHIFTS_DAYS} days'
    and exists (
      select 1 from jsonb_array_elements(z.close_hand_ins_left) h
      where {_LEFT_NOW}
        > {_RECEIVED} + {_WRITTEN_OFF})
  order by z.closed_at desc, z.id
  limit {LEFT_SHIFTS_OWED_MAX}
)
select id from recent union select id from owed
order by 1"""
_LEFT_RECEIPTS = """
with r as (
  select m.id, m.shift_id from public.pos_cash_movement m
  where m.tenant_id = %(tenant)s and m.location_id = %(location)s
    and m.from_shift_id = any(%(left)s)
)
select r.id from r
union
select c.id from public.pos_cash_movement c
  join r on c.shift_id = r.shift_id and c.corrects_id = r.id
where c.tenant_id = %(tenant)s and c.location_id = %(location)s
order by 1"""

# `payment_shifts` (contract v0.10, #380): the location's shifts that are not open and that a
# payment of the snapshot's orders names (`tamal_pos_core.payment_shifts`), and since v0.14
# (#408) the closed shift that is the drawer of a payment taken after its shift's close: the
# same register, a business date from the named shift's to `NEXT_DRAWER_DAYS` open days after
# (the location's `closed_weekdays`, since v0.19, #410: `drawer_sql.in_reach`), open when
# the payment was taken, the latest opened then the lowest id, else (since v0.23, ERMO's #410
# answer) the first opened after it, then the lowest id (`tamal_pos_core.drawer_of`,
# `drawer_sql.may_take`). A
# later-opened shift that has since closed is in no other part of the snapshot, and without it a
# tablet would pick an earlier-opened open shift. Read after `app.pos_snapshot_documents`, in the
# same repeatable read transaction, so no migration replaces that function; `pos_payment
# (tenant_id, order_id)` is indexed. #1489 (proposed): also every closed shift of another register
# of the location open when a waiter's cash at the table of these orders was reversed there by
# someone else (`reversal_device_id`, `reversal_at`): the drawer that paid it back
# (`tamal_pos_core.refund_drawer.refund_shift` picks one; extra ones are harmless).
_PAYMENT_SHIFTS = f"""
select z.id from public.pos_shift z
where z.tenant_id = %(tenant)s and z.location_id = %(location)s and z.status <> 'open'
  and z.id in (
    select y.shift_id from public.pos_payment y
    where y.tenant_id = %(tenant)s and y.order_id = any(%(orders)s)
    union
    select (select d.id from public.pos_shift d
            where d.tenant_id = n.tenant_id and d.location_id = n.location_id
              and d.device_id = n.device_id
              and d.business_date between n.business_date and n.business_date + {REACH}
              and {in_reach("n.business_date", "d.business_date", "l.closed_weekdays")}
              and {may_take("d", "y.created_at_device")}
            order by d.opened_at <= y.created_at_device desc,
                     case when d.opened_at <= y.created_at_device then d.opened_at end desc,
                     d.opened_at, d.id
            limit 1)
    from public.pos_payment y
    join public.pos_shift n on n.tenant_id = y.tenant_id and n.id = y.shift_id
    join public.location l on l.tenant_id = n.tenant_id and l.id = n.location_id
    where y.tenant_id = %(tenant)s and y.order_id = any(%(orders)s)
      and n.location_id = %(location)s and n.closed_at is not null
      and y.created_at_device > n.closed_at
    union
    select d.id from public.pos_payment y
    join public.pos_shift n on n.tenant_id = y.tenant_id and n.id = y.shift_id
    join public.pos_shift d on d.tenant_id = n.tenant_id and d.location_id = n.location_id
      and d.device_id = y.reversal_device_id and d.device_id <> n.device_id
      and d.opened_at <= y.reversal_at
      and (d.closed_at is null or y.reversal_at <= d.closed_at)
    where y.tenant_id = %(tenant)s and y.order_id = any(%(orders)s)
      and n.location_id = %(location)s and y.at_table and y.reversal_by <> y.created_by)
order by z.id"""
# Also in `shift_orders` (contract v0.10, review R2-M1 of #377): the location's orders that are
# no longer open with a payment into a closed shift of an open shift's register (`device_id`),
# taken after that one's close (while the open one was, or since v0.23 before it opened, #410):
# its cash may be in the open shift's drawer (`tamal_pos_core.drawer_of` decides; a shift
# between them may take it instead, and `_PAYMENT_SHIFTS` then names that one), so a tablet's
# expected cash is the server's. The
# closed shift's business date is at most two open days before the open one's, the bound
# `drawer_of` keeps (`NEXT_DRAWER_DAYS`, #385; open days by the location's `closed_weekdays`
# since v0.19, #410: `drawer_sql.in_reach`; `test_drawer_bound.py` pins it). Read before
# `_PAYMENT_SHIFTS`, which then names the closed shift. Indexed: `pos_shift (tenant_id,
# location_id) where open`, `pos_shift (tenant_id, location_id, business_date)`, `pos_payment
# (tenant_id, shift_id)`.
_DRAWER_ORDERS = f"""
select distinct y.order_id
from public.pos_shift s
join public.location l on l.tenant_id = s.tenant_id and l.id = s.location_id
join public.pos_shift z on z.tenant_id = s.tenant_id and z.location_id = s.location_id
  and z.device_id = s.device_id and z.id <> s.id and z.closed_at is not null
  and z.business_date between s.business_date - {REACH} and s.business_date
  and {in_reach("z.business_date", "s.business_date", "l.closed_weekdays")}
join public.pos_payment y on y.tenant_id = z.tenant_id and y.shift_id = z.id
  and y.created_at_device > z.closed_at
join public.pos_order o on o.tenant_id = y.tenant_id and o.id = y.order_id
  and o.location_id = s.location_id and o.status <> 'open'
where s.tenant_id = %(tenant)s and s.location_id = %(location)s and s.status = 'open'
order by y.order_id"""
# Also in `shift_orders` since v0.97.0 (#1507, proposed): the location's orders that are no
# longer open of its business today (`app.business_today`, the cutoff applied: the day
# `_on_a_recorded_day` checks it reads with), so a waiter's "Mi turno" on a tablet that downloads
# a snapshot after a cashier's close keeps her day's sales and tips
# (`tamal_pos_core.orders_of_business_day`). Read before `_PAYMENT_SHIFTS`, which then names the
# closed shifts they were paid into. Indexed by `pos_order_day_id_idx` (tenant_id, location_id,
# business_date, id; migration 20261209200000). Not capped, like `_SHIFT_ORDERS`: one location's
# orders of one business day (TM-1844: of the 7 business days up to today, `_DAY_ORDERS` below).
# #1576 (proposed, "propina-tuya"): the payouts of a waiter's card tips that name a payment of
# the orders the snapshot sends (`tip_payout`, `covers_payment_ids`), whatever shift they were
# paid in: without one paid in a shift that has closed since, a device would show her tips as
# still owed and its cashier would pay them again. `pos_cash_movement_covers_idx` serves it.
_TIP_PAYOUTS = """
select m.id from public.pos_cash_movement m
where m.tenant_id = %(tenant)s and m.location_id = %(location)s and m.kind = 'tip_payout'
  and m.covers_payment_ids && array(
    select p.id from public.pos_payment p
    where p.tenant_id = %(tenant)s and p.location_id = %(location)s
      and p.order_id = any(%(orders)s))
order by m.id"""
# TM-1844 (proposed): and the 6 business days before it, so the tablet's "Cuentas cerradas" finds a
# regular's last order for a week (`tamal_pos_core.orders_of_recent_days`). The same orders every
# device of the location already reads today; only the days grow. A device reads them as it reads
# the day's: by its token, for its own location (`location` is the token's).
# TODO: #1986 a week of 1,000 closed bills is about 5.5 MiB of snapshot, uncompressed: gzip the
# responses, or send the older days on demand.
_DAY_ORDERS = """
select o.id from public.pos_order o
where o.tenant_id = %(tenant)s and o.location_id = %(location)s and o.status <> 'open'
  and o.business_date between app.business_today(%(location)s) - 6
    and app.business_today(%(location)s)
order by o.id"""
MAX_PULL_LIMIT: Final = 500  # the contract's `limit` (le=500)
_MAX_SEQ: Final = 9_223_372_036_854_775_807  # a bigint
LOCK_TIMEOUT: Final = "5s"  # the record step waits this long for the lock
STATEMENT_TIMEOUT: Final = "60s"  # and runs at most this long
RECORD_ROLE: Final = "service_role"
_DAY_TRIES: Final = 3  # a day turns between recording it and reading at most once in practice

_CURSOR_VERSION: Final = "c1"
_CURSOR = re.compile(r"c1\.(0|[1-9][0-9]{0,18})\.([0-9a-f]{8})", re.ASCII)

Conn = psycopg.Connection[Any]


class SyncDayBusy(Exception):
    """Recording the location's day did not finish in time (another run holds its lock), or the
    day kept turning. Retryable: the route answers 503 with Retry-After."""


def _location_tag(location_id: UUID) -> str:
    return hashlib.sha256(location_id.bytes).hexdigest()[:8]


def encode_cursor(location_id: UUID, seq: int) -> str:
    """The opaque cursor for place `seq` of a location's sequence."""
    if not 0 <= seq <= _MAX_SEQ:
        raise ValueError(f"{seq} is not a place in a sync sequence")
    return f"{_CURSOR_VERSION}.{seq}.{_location_tag(location_id)}"


def decode_cursor(location_id: UUID, cursor: str) -> int | None:
    """The place a cursor holds, or None when this server did not give it for this location."""
    match = _CURSOR.fullmatch(cursor)
    if match is None or match.group(2) != _location_tag(location_id):
        return None
    seq = int(match.group(1))
    return seq if seq <= _MAX_SEQ else None


def cursor_position(seq: int | None, *, floor: int, head: int) -> int | None:
    """Where a pull starts, or None for `reset_required`: an unreadable cursor, one above the
    head (never given out here), or one below the floor (change rows it needs were dropped)."""
    if seq is None or seq > head or seq < floor:
        return None
    return seq


@dataclass(frozen=True)
class SnapshotScope:
    """What a snapshot carries, as ids. `catalog` and `documents` have every key, maybe empty."""

    cursor: str
    head: int
    catalog: dict[CatalogEntity, list[UUID]]
    documents: dict[SnapshotPart, list[UUID]]


@dataclass(frozen=True)
class PullScope:
    """One page of a pull, as ids, in the order of their last change.

    `reset_required`: the cursor cannot be trusted; the device pushes its outbox and takes a
    snapshot. Then nothing else is set and `cursor` is the one it sent, so a device that ignores
    the flag can never skip changes with it.
    """

    cursor: str
    has_more: bool
    reset_required: bool = False
    upserts: dict[CatalogEntity, list[UUID]] = field(default_factory=dict)
    deleted: dict[CatalogEntity, list[UUID]] = field(default_factory=dict)
    location_changed: bool = False
    settings_changed: bool = False
    orders: list[UUID] = field(default_factory=list)
    shifts: list[UUID] = field(default_factory=list)
    cash_movements: list[UUID] = field(default_factory=list)


def _require_idle(conn: Conn) -> None:
    if conn.autocommit or conn.info.transaction_status != TransactionStatus.IDLE:
        raise ValueError("needs a connection that is not autocommit and has no transaction open")


def _one(conn: Conn, sql: str, args: tuple[object, ...]) -> Any:
    row = conn.execute(sql, args).fetchone()
    assert row is not None
    return row[0]


def _on_a_recorded_day[T](
    conn: Conn, tenant_id: UUID, location_id: UUID, read: Callable[[], T]
) -> T:
    """Records the location's day, then runs `read` in a read-only `repeatable read` transaction
    whose first statement checks that the day recorded is the day it reads with."""
    _require_idle(conn)
    # Each first read of a day may wait for the location's lock, up to LOCK_TIMEOUT, holding a
    # connection: the route limits how often one tablet reads (`v1.pos_limits`, TM-330).
    for _ in range(_DAY_TRIES):
        _record_day(conn, tenant_id, location_id)
        with conn.transaction():
            conn.execute("set transaction isolation level repeatable read, read only")
            conn.execute(f"set local role {RECORD_ROLE}")  # a read never runs as a superuser
            if _one(
                conn,
                "select app.sync_dated_through(%s, %s) is not distinct from app.business_today(%s)",
                (tenant_id, location_id, location_id),
            ):
                return read()
    raise SyncDayBusy(f"the day of location {location_id} kept changing while it was read")


def _record_day(conn: Conn, tenant_id: UUID, location_id: UUID) -> None:
    """`app.record_sync_day` in a short transaction of its own: at read committed whatever the
    connection's default (the lock's re-check under repeatable read would fail with 40001), as
    service_role (a write on a GET path never runs as a superuser), with lock and statement
    timeouts as `costing/nightly.py`. A timeout raises SyncDayBusy: answer "try again later"."""
    try:
        with conn.transaction():
            conn.execute("set transaction isolation level read committed")
            conn.execute(f"set local role {RECORD_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
            conn.execute("select app.record_sync_day(%s, %s)", (tenant_id, location_id))
    except (psycopg.errors.LockNotAvailable, psycopg.errors.QueryCanceled) as error:
        raise SyncDayBusy(f"the day of location {location_id} is being recorded: retry") from error


def read_snapshot_scope(conn: Conn, tenant_id: UUID, location_id: UUID) -> SnapshotScope:
    """Everything a device at the location holds, and the cursor of that moment."""
    return read_snapshot(conn, tenant_id, location_id, lambda scope: scope)


def read_snapshot[T](
    conn: Conn, tenant_id: UUID, location_id: UUID, build: Callable[[SnapshotScope], T]
) -> T:
    """`build` turns the scope into the answer (`documents.Reader`) in the same transaction, so
    the documents are those of the cursor's moment."""
    return _on_a_recorded_day(
        conn, tenant_id, location_id, lambda: build(_snapshot(conn, tenant_id, location_id))
    )


def _snapshot(conn: Conn, tenant_id: UUID, location_id: UUID) -> SnapshotScope:
    """The snapshot's read, inside the transaction of `_on_a_recorded_day`."""
    head: int = _one(conn, "select app.sync_head(%s, %s)", (tenant_id, location_id))
    catalog: dict[CatalogEntity, list[UUID]] = {e: [] for e in CATALOG_ENTITIES}
    for entity, entity_id in conn.execute(
        "select entity_type, entity_id from app.pos_sync_members(%s, %s) "
        "order by entity_type, entity_id",
        (tenant_id, location_id),
    ):
        catalog[entity].append(entity_id)
    documents: dict[SnapshotPart, list[UUID]] = {p: [] for p in SNAPSHOT_PARTS}
    for part, entity_id in conn.execute(
        "select part, entity_id from app.pos_snapshot_documents(%s, %s) order by part, entity_id",
        (tenant_id, location_id),
    ):
        documents[part].append(entity_id)
    params: dict[str, object] = {"tenant": tenant_id, "location": location_id}
    drawer = [row[0] for row in conn.execute(_DRAWER_ORDERS, params)]
    day = [row[0] for row in conn.execute(_DAY_ORDERS, params)]
    documents["shift_orders"] = sorted({*documents["shift_orders"], *drawer, *day})
    held = documents["open_orders"] + documents["shift_orders"]
    params["orders"] = held
    documents["payment_shifts"] = [row[0] for row in conn.execute(_PAYMENT_SHIFTS, params)]
    left = [row[0] for row in conn.execute(_LEFT_SHIFTS, params)]
    documents["left_shifts"] = left
    # TM-1511: a receipt naming an OPEN shift (a cashier received a waiter's at-table cash of it in
    # another open shift) travels the same way, so the snapshot after the receiving shift closed
    # still shows that cash as received
    named = sorted({*left, *documents["open_shifts"]})
    late = [row[0] for row in conn.execute(_LEFT_RECEIPTS, {**params, "left": named})]
    # TM-1576: and the payouts of the card tips of the orders it sends
    paid = [row[0] for row in conn.execute(_TIP_PAYOUTS, params)]
    documents["cash_movements"] = sorted({*documents["cash_movements"], *late, *paid})
    # The documents of these ids: `documents.Reader`, through `read_snapshot`'s `build`.
    return SnapshotScope(
        cursor=encode_cursor(location_id, head), head=head, catalog=catalog, documents=documents
    )


def read_pull_page(
    conn: Conn, tenant_id: UUID, location_id: UUID, cursor: str, limit: int
) -> PullScope:
    """What changed at the location after `cursor`, at most `limit` things."""
    return read_pull(conn, tenant_id, location_id, cursor, limit, lambda scope: scope)


def read_pull[T](
    conn: Conn,
    tenant_id: UUID,
    location_id: UUID,
    cursor: str,
    limit: int,
    build: Callable[[PullScope], T],
) -> T:
    """`build` turns the page into the answer in the same transaction, as `read_snapshot`."""
    if not 1 <= limit <= MAX_PULL_LIMIT:
        raise ValueError(f"limit is 1 to {MAX_PULL_LIMIT}, not {limit}")
    return _on_a_recorded_day(
        conn,
        tenant_id,
        location_id,
        lambda: build(_pull(conn, tenant_id, location_id, cursor, limit)),
    )


def _pull(conn: Conn, tenant_id: UUID, location_id: UUID, cursor: str, limit: int) -> PullScope:
    """The pull's read, inside the transaction of `_on_a_recorded_day`."""
    head, floor = conn.execute(
        "select app.sync_head(%s, %s), app.sync_floor(%s, %s)",
        (tenant_id, location_id, tenant_id, location_id),
    ).fetchone() or (0, 0)
    after = cursor_position(decode_cursor(location_id, cursor), floor=floor, head=head)
    if after is None:
        return PullScope(cursor=cursor, has_more=False, reset_required=True)
    rows = conn.execute(
        "select seq, entity_type, entity_id, present from app.pos_sync_page(%s, %s, %s, %s, %s)",
        (tenant_id, location_id, after, head, limit + 1),
    ).fetchall()
    page = rows[:limit]
    return _scope(location_id, after, page, has_more=len(rows) > limit)


def _scope(
    location_id: UUID,
    after: int,
    page: Iterable[tuple[int, str, UUID, bool]],
    *,
    has_more: bool,
) -> PullScope:
    upserts: dict[CatalogEntity, list[UUID]] = {e: [] for e in CATALOG_ENTITIES}
    deleted: dict[CatalogEntity, list[UUID]] = {e: [] for e in CATALOG_ENTITIES}
    orders: list[UUID] = []
    shifts: list[UUID] = []
    cash_movements: list[UUID] = []
    location_changed = settings_changed = False
    last = after
    for seq, entity, entity_id, present in page:
        last = seq
        if entity == "order":
            orders.append(entity_id)
        elif entity == "shift":
            shifts.append(entity_id)
        elif entity == "cash_movement":
            cash_movements.append(entity_id)
        elif entity == "location":
            location_changed = True
        elif entity == "settings":
            settings_changed = True
        elif entity in CATALOG_ENTITIES:
            # Note: a menu item tied to one location is sent as deleted (id only) to the tenant's
            # other locations; a harmless id-only leak within a tenant.
            (upserts if present else deleted)[entity].append(entity_id)
        else:  # the database refuses any other kind; a new one must be handled here first
            raise ValueError(f"unknown sync entity {entity!r}")
    return PullScope(
        cursor=encode_cursor(location_id, last),
        has_more=has_more,
        upserts=upserts,
        deleted=deleted,
        location_changed=location_changed,
        settings_changed=settings_changed,
        orders=orders,
        shifts=shifts,
        cash_movements=cash_movements,
    )
