"""ERMO's two open rules for held sales and the Tamal start date (#312), in one place.

Neither is decided yet (docs/decisions/pos-sync.md, "Who may clear a held sale, and who may set
or move a location's Tamal start date?"; docs/decisions/data-model.md, "What does a location with
no Tamal start date count?"). Each is one constant below, set to the stricter answer, and every
route reads it only through this module, so his answer is a one-line change:

1. `WHO_MAY`. `ownerdate`: an owner or admin clears any hold and sets the date; a manager clears
   holds of their locations except one they caused (they took part in the order), and never sets
   the date. `managersall`: an owner, admin or manager of the location does all of it (the
   database's own check, `app.pos_sales_approver`, which still guards every write).
2. `NO_DATE`. `warn`: a location with no date counts no POS sale (`not_set`, with a warning).
   `autostart`: its POS sales count from its first pairing (`from_first_pairing`). The database
   counts POS sales from a `pos_sales_cutover` row only, so under `autostart` pairing the
   location's first device writes one (`start_on_pairing`) with no `set_by`: that row is the
   automatic date, and the read shows it as `from_first_pairing`, not as a date a person chose.

Acknowledging a `merged_away` row is information, not an approval: an owner, admin or manager may
under either answer. A PIN session never acts: an approval needs the person's own account.
"""

import datetime as dt
from dataclasses import dataclass
from enum import StrEnum
from typing import Any
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb

from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import Role

Conn = psycopg.Connection[Any]


class WhoMay(StrEnum):
    ownerdate = "ownerdate"
    managersall = "managersall"


class NoDate(StrEnum):
    warn = "warn"
    autostart = "autostart"


# TODO: #312 ERMO decision pending; see docs/decisions/pos-sync.md
WHO_MAY = WhoMay.ownerdate
# TODO: #312 ERMO decision pending; see docs/decisions/pos-sync.md
NO_DATE = NoDate.warn

APPROVERS = frozenset({Role.owner, Role.admin, Role.manager})
"""Who may act at all (`app.pos_sales_approver`); `support` and the POS roles only read."""
_DATE_SETTERS = {
    WhoMay.ownerdate: frozenset({Role.owner, Role.admin}),
    WhoMay.managersall: APPROVERS,
}


@dataclass(frozen=True, slots=True)
class Refusal:
    """Why the caller may not: the `403` code, its Spanish line, and the audit row's reason."""

    code: ErrorCode
    message: str
    message_es: str
    reason: str


ACCOUNT_NEEDED = Refusal(
    ErrorCode.forbidden,
    "a PIN session may not approve sales or set the start date: use your account",
    s.ACCOUNT_NEEDED_ES,
    "pin_session",
)
ROLE_NOT_ALLOWED = Refusal(
    ErrorCode.role_not_allowed,
    "this role may not do this at this location",
    s.ROLE_NOT_ALLOWED_ES,
    "role",
)
OWN_HOLD = Refusal(
    ErrorCode.cannot_clear_own_hold,
    "the hold came from a change the caller took part in",
    s.CANNOT_CLEAR_OWN_ES,
    "own_hold",
)
DATE_OWNER_ONLY = Refusal(
    ErrorCode.role_not_allowed,
    "only an owner or admin sets the start date",
    s.CANNOT_SET_ES,
    "role",
)


def act_refusal(role: Role, *, pin: bool, action: s.ReviewAction, caused: bool) -> Refusal | None:
    """Why this caller may not clear or acknowledge a row of a location in their scope (None:
    they may). `caused`: they took part in the order (`took_part`)."""
    if pin:
        return ACCOUNT_NEEDED
    if role not in APPROVERS:
        return ROLE_NOT_ALLOWED
    if (
        action is s.ReviewAction.clear
        and WHO_MAY is WhoMay.ownerdate
        and role is Role.manager
        and caused
    ):
        return OWN_HOLD
    return None


def set_refusal(role: Role, *, pin: bool) -> Refusal | None:
    """Why this caller may not set, move or remove a start date in their scope (None: they may)."""
    if pin:
        return ACCOUNT_NEEDED
    if role in _DATE_SETTERS[WHO_MAY]:
        return None
    return DATE_OWNER_ONLY if role in APPROVERS else ROLE_NOT_ALLOWED


def needs_took_part(role: Role) -> bool:
    """Whether the list must know which held orders the caller took part in."""
    return WHO_MAY is WhoMay.ownerdate and role is Role.manager


TOOK_PART = """
with mine as (
  select st.id from public.staff st where st.tenant_id = %(tenant)s and st.user_id = %(user)s
)
select o.id from public.pos_order o
where o.tenant_id = %(tenant)s and o.id = any(%(orders)s)
  and (o.opened_by in (select id from mine) or o.assigned_to in (select id from mine)
    or exists (select 1 from public.pos_order_line l
               where l.tenant_id = o.tenant_id and l.order_id = o.id
                 and (l.created_by in (select id from mine) or l.void_by in (select id from mine)
                      or l.void_authorized_by in (select id from mine)))
    or exists (select 1 from public.pos_payment y
               where y.tenant_id = o.tenant_id and y.order_id = o.id
                 and (y.created_by in (select id from mine)
                      or y.reversal_by in (select id from mine)
                      or y.reversal_authorized_by in (select id from mine)))
    or exists (select 1 from public.pos_order_event e
               where e.tenant_id = o.tenant_id and e.order_id = o.id
                 and (e.by in (select id from mine) or e.authorized_by in (select id from mine))))
"""


def took_part(conn: Conn, tenant_id: UUID, user_id: UUID, orders: list[UUID]) -> set[UUID]:
    """The orders among `orders` that a staff member linked to `user_id` opened, served, sold
    on, voided, took or reversed a payment of, or authorized any of it on. Under `ownerdate`
    a manager may not clear their holds: "the hold they caused" is read as "an order they
    worked on", which never lets a manager clear their own flagged change. Runs as the backend
    (the caller's transaction must be in `service_role`)."""
    if not orders:
        return set()
    rows = conn.execute(TOOK_PART, {"tenant": tenant_id, "user": user_id, "orders": orders})
    return {r[0] for r in rows.fetchall()}


@dataclass(frozen=True, slots=True)
class Counting:
    """What a location's POS sales count from, as `LocationCutover` says it."""

    status: s.CutoverStatus
    cutover_date: dt.date | None
    pos_counts_from: dt.date | None
    warning_es: str | None


def counting(date: dt.date | None, set_by: UUID | None) -> Counting:
    """From the location's `pos_sales_cutover` row (`date` None: there is none). A row with no
    `set_by` is the automatic date under `autostart`; under `warn` every row is a set date."""
    if date is None:
        return Counting(s.CutoverStatus.not_set, None, None, s.WARNING_NOT_SET_ES)
    if NO_DATE is NoDate.autostart and set_by is None:
        return Counting(
            s.CutoverStatus.from_first_pairing, None, date, s.WARNING_FROM_FIRST_PAIRING_ES
        )
    return Counting(s.CutoverStatus.set, date, date, None)


def removal_target(
    first_paired_on: dt.date | None, sr_sales_until: dt.date | None
) -> dt.date | None:
    """What `PUT {"cutover_date": null}` leaves: nothing under `warn`; under `autostart` the
    first pairing day again, unless no tablet was paired or SR sales are loaded on it or later
    (then nothing: the two would count the same day)."""
    if NO_DATE is NoDate.warn or first_paired_on is None:
        return None
    if sr_sales_until is not None and sr_sales_until >= first_paired_on:
        return None
    return first_paired_on


FIRST_PAIRED_ON = """
select (min(d.created_at) at time zone l.timezone)::date
from public.location l
join public.pos_device d on d.tenant_id = l.tenant_id and d.location_id = l.id
where l.tenant_id = %(tenant)s and l.id = %(location)s
group by l.timezone
"""
SR_SALES_UNTIL = """
select max(split_part(b.slice_key, ':', 4)::date) from public.import_batch b
where b.tenant_id = %(tenant)s and b.location_id = %(location)s and b.status = 'applied'
  and b.parser <> 'tamal_pos@v1'
  and b.slice_key ~ '^[^:]+:[^:]+:\\d{4}-\\d{2}-\\d{2}:\\d{4}-\\d{2}-\\d{2}$'
"""
"""The last day an applied Soft Restaurant sales batch covers (as `app.pos_sales_sr_from`)."""


def one_date(conn: Conn, sql: str, tenant_id: UUID, location_id: UUID) -> dt.date | None:
    row = conn.execute(sql, {"tenant": tenant_id, "location": location_id}).fetchone()
    return None if row is None else row[0]


def start_on_pairing(conn: Conn, tenant_id: UUID, location_id: UUID) -> dt.date | None:
    """Under `autostart`, called in the pairing's transaction as the backend: the location's
    POS sales count from its first pairing day, unless a date is already there, the location
    already stored POS orders (a person moves the date then: the move re-projects them), or SR
    sales are loaded on that day or later. Answers the date it wrote, with an audit row."""
    if NO_DATE is not NoDate.autostart:
        return None
    first = one_date(conn, FIRST_PAIRED_ON, tenant_id, location_id)
    if (
        first is None
        or removal_target(first, one_date(conn, SR_SALES_UNTIL, tenant_id, location_id)) is None
    ):
        return None
    row = conn.execute(
        """insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)
           select %(tenant)s, %(location)s, %(first)s
           where not exists (select 1 from public.pos_order o
                             where o.tenant_id = %(tenant)s and o.location_id = %(location)s)
           on conflict (tenant_id, location_id) do nothing
           returning cutover_date""",
        {"tenant": tenant_id, "location": location_id, "first": first},
    ).fetchone()
    if row is None:
        return None
    conn.execute(
        """insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type,
                                         entity_id, before, after)
           values (%s, 'system', 'web', 'pos_sales.cutover_autostart', 'location', %s, %s, %s)""",
        (
            tenant_id,
            location_id,
            Jsonb({"cutover_date": None}),
            Jsonb({"cutover_date": first.isoformat(), "rule": "autostart"}),
        ),
    )
    return first
