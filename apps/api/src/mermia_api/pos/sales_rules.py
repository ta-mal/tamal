"""ERMO's two open rules for held sales and the Tamal start date (#312), in one place.

Neither is decided yet (docs/decisions/pos-sync.md, "Who may clear a held sale, and who may set
or move a location's Tamal start date?"; docs/decisions/data-model.md, "What does a location with
no Tamal start date count?"). Each is one constant below, set to the stricter answer, and every
route reads it only through this module, so his answer is a one-line change:

1. `WHO_MAY`. `ownerdate`: an owner or admin clears any hold and sets the date; a manager clears
   holds of their locations except one they caused (they took part in the order) or one where
   that can't be known (`own_holds`: an unproven PIN behind it, or no staff row of theirs linked
   at the location, which is every manager until #157), and never sets the date. `managersall`:
   an owner, admin or manager of the location does all of it (the database's own check,
   `app.pos_sales_approver`, which still guards every write).
2. `NO_DATE`. `warn`: a location with no date counts no POS sale (`not_set`, with a warning).
   `autostart`: its POS sales count from its first pairing (`from_first_pairing`). The database
   counts POS sales from a `pos_sales_cutover` row only, so under `autostart` pairing the
   location's first device writes one (`start_on_pairing`) with no `set_by`: that row is the
   automatic date, and the read shows it as `from_first_pairing`, not as a date a person chose.

Acknowledging a `merged_away` row is information, not an approval: an owner, admin or manager may
under either answer. A PIN session never acts: an approval needs the person's own account.

A held cash shift (#293, contract v0.8) is cleared under the same `WHO_MAY`: under `ownerdate` a
manager who opened or closed it (in any value a tablet sent, `shift_staff`), one an unproven PIN
leaves unknown, or one with no linked staff row at its location may not (`own_shift_holds`).

"""

import datetime as dt
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Protocol
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import Role
from tamal_contracts.pos import Order, Shift
from tamal_pos_core import values_of
from tamal_pos_core.flags import order_staff

log = logging.getLogger(__name__)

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
    # TODO: #347 the contract's reworded line ("una venta en la que participaste")
    s.CANNOT_CLEAR_OWN_ES,
    "own_hold",
)
# TODO: #347 move these two lines into the contract (tamal_contracts.sales_review).
UNVERIFIED_ES = (
    "No podemos confirmar quién hizo este cambio. Pide al dueño o a un administrador que lo "
    "apruebe."
)
UNLINKED_ES = (
    "No podemos confirmar si participaste en esta venta: tu cuenta todavía no está vinculada a "
    "tu PIN de esta sucursal. Pide al dueño o a un administrador que la libere."
)
UNVERIFIED = Refusal(
    ErrorCode.cannot_clear_own_hold,
    "no PIN proves who did a change behind the hold: only an owner or admin clears it",
    UNVERIFIED_ES,
    "unverified",
)
UNLINKED = Refusal(
    ErrorCode.cannot_clear_own_hold,
    "the caller's account has no staff row at this location: taking part can't be ruled out",
    UNLINKED_ES,
    "unlinked",
)
DATE_OWNER_ONLY = Refusal(
    ErrorCode.role_not_allowed,
    "only an owner or admin sets the start date",
    s.CANNOT_SET_ES,
    "role",
)


def act_refusal(
    role: Role, *, pin: bool, action: s.ReviewAction, own: Refusal | None = None
) -> Refusal | None:
    """Why this caller may not clear or acknowledge a row of a location in their scope (None:
    they may). `own`: why the hold may be theirs (`own_holds`), which stops a manager under
    `ownerdate` only."""
    if pin:
        return ACCOUNT_NEEDED
    if role not in APPROVERS:
        return ROLE_NOT_ALLOWED
    if (
        action is s.ReviewAction.clear
        and WHO_MAY is WhoMay.ownerdate
        and role is Role.manager
        and own is not None
    ):
        return own
    return None


def set_refusal(role: Role, *, pin: bool) -> Refusal | None:
    """Why this caller may not set, move or remove a start date in their scope (None: they may)."""
    if pin:
        return ACCOUNT_NEEDED
    if role in _DATE_SETTERS[WHO_MAY]:
        return None
    return DATE_OWNER_ONLY if role in APPROVERS else ROLE_NOT_ALLOWED


def needs_own_check(role: Role) -> bool:
    """Whether a held order's or shift's clear needs `own_holds` / `own_shift_holds` for this
    caller."""
    return WHO_MAY is WhoMay.ownerdate and role is Role.manager


MINE = "select st.id from public.staff st where st.tenant_id = %(tenant)s and st.user_id = %(user)s"
"""The caller's POS staff rows. `staff.user_id` is the only link from an account to them."""
HELD_ORDERS = """
select o.id, 'identity_unverified' = any(o.flags), app.pos_order_document(o.tenant_id, o.id)::text,
       exists (select 1 from public.staff st
               join public.staff_location sl on sl.tenant_id = st.tenant_id and sl.staff_id = st.id
               where st.tenant_id = o.tenant_id and st.user_id = %(user)s
                 and sl.location_id = o.location_id), '{}'::uuid[]
from public.pos_order o where o.tenant_id = %(tenant)s and o.id = any(%(ids)s)
"""
"""Per order: whether an unproven PIN holds it (the flag `app.pos_sales_hold` reads), the order as
the push stores it, and whether the caller has a staff row linked at its location."""
HELD_SHIFTS = """
select s.id, 'identity_unverified' = any(s.flags) or s.took_part_overflow,
       app.pos_shift_document(s.tenant_id, s.id)::text,
       exists (select 1 from public.staff st
               join public.staff_location sl on sl.tenant_id = st.tenant_id and sl.staff_id = st.id
               where st.tenant_id = s.tenant_id and st.user_id = %(user)s
                 and sl.location_id = s.location_id), s.took_part
from public.pos_shift s where s.tenant_id = %(tenant)s and s.id = any(%(ids)s)
"""
"""The same per shift (#293): its flags, the shift as stored, the link, and everyone any value of
it ever named (`took_part`, append-only, #349 round 4; past its bound, as unproven)."""


def own_holds(
    conn: Conn, tenant_id: UUID, user_id: UUID, orders: list[UUID]
) -> dict[UUID, Refusal]:
    """The held orders among `orders` that a manager may not clear under `ownerdate`, and why.
    "A hold they caused" is read as "an order they took part in": a staff row linked to their
    account is one of the people the order names (`order_staff`, the list the flags that hold it
    read: opening, serving, selling, discounts, voids, payments and their reversals, events, and
    who authorized any of them). It fails safe where that can't be known:
    - an unproven PIN holds it (`identity_unverified`): who did the change is unknown, so only an
      owner or admin clears it;
    - the caller has no staff row linked at the order's location: whether they took part is
      unknown.
    Runs as the backend (the caller's transaction must be in `service_role`)."""
    return _own(conn, HELD_ORDERS, tenant_id, user_id, orders, _why_own)


def own_shift_holds(
    conn: Conn, tenant_id: UUID, user_id: UUID, shifts: list[UUID]
) -> dict[UUID, Refusal]:
    """As `own_holds`, for held cash shifts (#293, contract v0.8): "took part" is opening or
    closing it (`shift_staff`), the same fail-safes. Runs as the backend."""
    return _own(conn, HELD_SHIFTS, tenant_id, user_id, shifts, why_own_shift)


class _Why(Protocol):
    def __call__(
        self, held_id: UUID, mine: set[UUID], document: str | None, /, *, unverified: bool,
        linked: bool, seen: Sequence[UUID],
    ) -> Refusal | None: ...  # fmt: skip


def _own(
    conn: Conn, sql: str, tenant_id: UUID, user_id: UUID, ids: list[UUID], why_of: _Why
) -> dict[UUID, Refusal]:
    if not ids:
        return {}
    args = {"tenant": tenant_id, "user": user_id, "ids": ids}
    # TODO: #157 nothing sets staff.user_id until the staff API links accounts to staff rows:
    # until then every manager is `unlinked` here, so only an owner or admin clears a hold.
    mine = {r[0] for r in conn.execute(MINE, args).fetchall()}
    found: dict[UUID, Refusal] = {}
    for held_id, unverified, document, linked, seen in conn.execute(sql, args).fetchall():
        why = why_of(held_id, mine, document, unverified=unverified, linked=linked, seen=seen)
        if why is not None:
            found[held_id] = why
    return found


def shift_staff(shift: Shift) -> set[UUID]:
    """Everyone a shift names: who opened and who closed it, kept or sent by any tablet (each
    tablet's first and latest opening and close, `received`; a recount is a close), and who made
    the standing recount (`recount`, v0.8.1), which a later value of its tablet can push out of
    `received` (`values_of` adds it back)."""
    named = {shift.opened_by}
    if shift.close is not None:
        named.add(shift.close.by)
    for value in values_of(shift):
        if value.opening is not None:
            named.add(value.opening.opened_by)
        if value.close is not None:
            named.add(value.close.by)
    return named


def _why_own(
    order_id: UUID, mine: set[UUID], document: str | None, *, unverified: bool, linked: bool,
    seen: Sequence[UUID] = (),  # an order's people are all in its document
) -> Refusal | None:  # fmt: skip
    try:
        named = set(order_staff(Order.model_validate_json(document or "")))
    except ValidationError:
        log.error(
            "sales review: stored order %s is outside the contract: owner clears it", order_id
        )
        return UNVERIFIED
    return _why(named, mine, unverified=unverified, linked=linked)


def why_own_shift(
    shift_id: UUID, mine: set[UUID], document: str | None, *, unverified: bool, linked: bool,
    seen: Sequence[UUID] = (),
) -> Refusal | None:  # fmt: skip
    """Why a manager may not clear this held shift under `ownerdate` (None: they may). `seen`:
    `pos_shift.took_part`, everyone a value of it ever named, also one a tablet's later value has
    since pushed out of `received` (#362), so "took part" never loses a person."""
    try:
        named = shift_staff(Shift.model_validate_json(document or "")) | set(seen)
    except ValidationError:
        log.error(
            "sales review: stored shift %s is outside the contract: owner clears it", shift_id
        )
        return UNVERIFIED
    return _why(set(named), mine, unverified=unverified, linked=linked)


def _why(
    named: set[UUID | None], mine: set[UUID], *, unverified: bool, linked: bool
) -> Refusal | None:
    if named & mine:
        return OWN_HOLD
    if unverified:
        return UNVERIFIED
    if not linked:
        return UNLINKED
    return None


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
    already stored POS orders (a person moves the date then: the move re-counts them), or SR
    sales are loaded on that day or later. Answers the date it wrote, with an audit row. Like a
    person's move (TM-314) it writes the date in this transaction and re-counts nothing in it:
    the pairing route runs `sales_approvals.finish_cutover_after` once it commits (with no
    stored order there is nothing of its own to re-count; a re-count left pending is finished)."""
    if NO_DATE is not NoDate.autostart:
        return None
    # The locks `app.pos_sales_set_cutover` takes, in its order: the location's cut-over lock
    # (an SR batch applying meanwhile, a date change and the hourly re-project each wait for this
    # date or see it), then its sync counter (a push storing the first order meanwhile).
    conn.execute("select app.pos_sales_lock_cutover(%s, %s)", (tenant_id, location_id))
    conn.execute("select app.lock_sync(%s, %s)", (tenant_id, location_id))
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
