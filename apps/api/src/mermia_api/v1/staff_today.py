"""#1736 (v0.169.0, proposed, recommended default "caja-con-fondo"; waiter loop r33): who works
today at a location, for a manager's Caja ("Hoy trabajan: Ana, Beto, Chuy"). Signature copied
from apps/mock-api `routes_staff_today.py`.

- **The server decides who is told** (`tamal_pos_core.staff_today.may_see_staff_today`): only
  someone who may reopen (`pos.reopen`), in their own account or a PIN session's token; anyone
  else is `403` before any row is read. A device token is no user token (`401`).
- The location is read as the person, so row-level security decides it (a PIN session sees only
  its device's location); any other is `404`, as another tenant's is.
- Then, as the backend, the PIN sessions of that location around the business day and the names
  of the people in them; `tamal_pos_core.staff_today.staff_today` keeps the business day's (the
  location's time zone and cutoff), drops a session flagged `identity_unverified`, and orders
  them. Names people, never money. Nothing here writes.
"""

import datetime as dt
import logging
from uuid import UUID

import psycopg
from fastapi import APIRouter

from tamal_contracts import identity as i
from tamal_contracts.common import ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_contracts.permissions import Role
from tamal_contracts.pos import PinSession, SyncFlag
from tamal_pos_core.context import business_date
from tamal_pos_core.staff_today import business_day_bounds, may_see_staff_today, staff_today

from .core import perm
from .errors import forbidden, not_found, unavailable
from .session import UserSession

log = logging.getLogger(__name__)

router = APIRouter(tags=["Staff and devices"])

BACKEND_ROLE = "service_role"
STATEMENT_TIMEOUT = "10s"
RETRY_AFTER = 5


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


@router.get(
    "/locations/{id}/staff-today",
    summary="Who works today at a location",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.pos_reopen),
)
def get_staff_today(id: UUID, s: UserSession) -> i.StaffTodayList:
    if not may_see_staff_today(s.caller.permissions):
        raise forbidden()
    row = s.conn.execute(
        "select timezone, business_day_cutoff from public.location where id = %s", (id,)
    ).fetchone()
    if row is None:
        raise not_found("location")
    zone, cutoff = str(row[0]), row[1]
    now = _now()
    s.conn.execute(f"set local role {BACKEND_ROLE}")
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    try:
        sessions = _sessions(s, id, now, zone, cutoff)
        people = _people(s, list({x.staff_id for x in sessions}))
    except psycopg.errors.QueryCanceled:
        log.warning("staff today: a read ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    # TODO: #1957 reset statement_timeout here too, as location_tablets.py does
    s.conn.execute("set local role authenticated")
    return i.StaffTodayList(
        location_id=id,
        business_date=business_date(now, zone, cutoff),
        items=staff_today(sessions, people, now=now, timezone=zone, cutoff=cutoff),
    )


def _sessions(
    s: UserSession, location: UUID, now: dt.datetime, zone: str, cutoff: dt.time
) -> list[PinSession]:
    """The location's unflagged PIN sessions within `business_day_bounds` of its business day of
    `now`: all of them, since the window holds hours of the days either side too and only
    `staff_today` knows which instants are the day's (a DST fold or gap included)."""
    start, end = business_day_bounds(business_date(now, zone, cutoff), zone, cutoff)
    # #1743: read by the index `pos_pin_session_day_idx` (tenant_id, location_id, started_at)
    rows = s.conn.execute(
        """select id, staff_id, device_id, started_at, proof, flags
           from public.pos_pin_session
           where tenant_id = %s and location_id = %s and started_at >= %s and started_at < %s
             and not (%s = any(flags))""",
        (s.caller.tenant_id, location, start, end, SyncFlag.identity_unverified.value),
    ).fetchall()
    return [
        PinSession(
            id=r[0],
            staff_id=r[1],
            device_id=r[2],
            started_at=r[3],
            proof=r[4],
            flags=[SyncFlag(f) for f in r[5] or []],
        )
        for r in rows
    ]


def _people(s: UserSession, ids: list[UUID]) -> dict[UUID, tuple[str, Role]]:
    """Name and POS role of each of `ids` who is one of the tenant's POS people."""
    if not ids:
        return {}
    rows = s.conn.execute(
        """select id, display_name, pos_role::text from public.staff
           where tenant_id = %s and id = any(%s) and pos_role is not null""",
        (s.caller.tenant_id, ids),
    ).fetchall()
    return {r[0]: (str(r[1]), Role(r[2])) for r in rows}
