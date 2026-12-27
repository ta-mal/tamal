"""#1736 (proposed, recommended default "caja-con-fondo"; waiter loop r33): who works today.

A manager's Caja says "Hoy trabajan: Ana, Beto, Chuy": every person who typed their PIN on a device
of the location during its business day (a PIN session is the POS's sign-in, so its clock-in), the
first in first. It names people, never money.

Only someone who may reopen (`pos.reopen`: an owner, an admin or a manager) is told. The server
answers `GET /v1/locations/{id}/staff-today` by `may_see_staff_today` (a device token names
nobody, so a device alone is never told) and the tablet asks only for such a person
(`apps/app/src/local/staffToday.ts`); both test themselves against the contract's cases
(`packages/api-contracts/vectors/staff_today.json`). The mock and the real API both build the list
with `staff_today`.
"""

import datetime as dt
from collections.abc import Iterable, Mapping
from uuid import UUID
from zoneinfo import ZoneInfo

from tamal_contracts.identity import STAFF_TODAY_MAX, StaffToday
from tamal_contracts.permissions import Permission, Role
from tamal_contracts.pos import PinSession, SyncFlag
from tamal_pos_core.context import business_date

SEES_STAFF_TODAY = Permission.pos_reopen
"""The permission that is told who works today: whoever may reopen."""


def may_see_staff_today(permissions: Iterable[Permission | str]) -> bool:
    """True when a holder of `permissions` may be told who works today. An empty list is
    nobody (a device's own token)."""
    return any(str(p) == SEES_STAFF_TODAY.value for p in permissions)


BOUNDS_PAD = dt.timedelta(hours=3)
"""Room each side of a business day's cutoffs: a cutoff in a DST fold falls twice, and one in a
gap never falls, so the clock reading alone can miss up to an hour of the day."""


def business_day_bounds(
    day: dt.date, timezone: str, cutoff: dt.time
) -> tuple[dt.datetime, dt.datetime]:
    """A window `[start, end)` that holds every instant `business_date` gives to `day`: from its
    cutoff to the next day's in the location's zone, `BOUNDS_PAD` wider each side. A reader
    narrows its sessions to it and keeps them all: it holds a few hours of the days either side
    too, so `staff_today` (never the reader) picks each person's first session of `day`."""
    zone = ZoneInfo(timezone)
    start = dt.datetime.combine(day, cutoff, zone).astimezone(dt.UTC)
    end = dt.datetime.combine(day + dt.timedelta(days=1), cutoff, zone).astimezone(dt.UTC)
    return start - BOUNDS_PAD, end + BOUNDS_PAD


def staff_today(
    sessions: Iterable[PinSession],
    staff: Mapping[UUID, tuple[str, Role]],
    *,
    now: dt.datetime,
    timezone: str,
    cutoff: dt.time,
) -> list[StaffToday]:
    """Who works on the location's business day of `now`: each person of `staff` (id -> name and
    role, the location's POS people) with a PIN session of that day, once, at their earliest
    session; sorted by that instant, then name, then id. `sessions` are the location's; one the
    server flagged `identity_unverified` (its proof did not check) is nobody's."""
    today = business_date(now, timezone, cutoff)
    first: dict[UUID, dt.datetime] = {}
    for session in sessions:
        if SyncFlag.identity_unverified in session.flags or session.staff_id not in staff:
            continue
        if business_date(session.started_at, timezone, cutoff) != today:
            continue
        seen = first.get(session.staff_id)
        if seen is None or session.started_at < seen:
            first[session.staff_id] = session.started_at
    people = [
        StaffToday(staff_id=sid, display_name=staff[sid][0], role=staff[sid][1], since=at)
        for sid, at in first.items()
    ]
    ordered = sorted(people, key=lambda p: (p.since, p.display_name, str(p.staff_id)))
    return ordered[:STAFF_TODAY_MAX]
