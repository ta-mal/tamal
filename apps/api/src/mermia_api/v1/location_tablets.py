"""#1927 (v0.241.0, proposed, recommended default "tablets-al-dia"; waiter loop r77): how the
location's tablets are, for a manager closing the day ("¿todo al día?"). Signature copied from
apps/mock-api `routes_tablets.py`.

- **The server decides who is told** (`tamal_pos_core.tablets.may_see_tablets`): only someone who
  may reopen (`pos.reopen`), in their own account or a PIN session's token; anyone else is `403`
  before any row is read. A device token is no user token (`401`).
- The location is read as the person, so row-level security decides it (a PIN session sees only
  its device's location); any other is `404`, as another tenant's is.
- Then, as the backend (a PIN session never holds `devices.manage`, which `pos_device`'s policy
  asks), the location's paired devices: name, `last_seen_at` and the latest outbox report the
  pulls left (contract section 9), with the database's clock; `tamal_pos_core.tablets` makes the
  rows. Never a token, a salt, an id or a folio prefix. Nothing here writes.
"""

import logging
from uuid import UUID

import psycopg
from fastapi import APIRouter

from tamal_contracts.common import ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_contracts.tablets import CONNECTED_WITHIN, TABLETS_MAX, TabletStatusList
from tamal_pos_core.tablets import DeviceSeen, may_see_tablets, tablet_status

from .core import perm
from .errors import forbidden, not_found, unavailable
from .session import UserSession

log = logging.getLogger(__name__)

router = APIRouter(tags=["Staff and devices"])

BACKEND_ROLE = "service_role"
STATEMENT_TIMEOUT = "5s"
RETRY_AFTER = 5


@router.get(
    "/locations/{id}/tablets",
    summary="How the location's tablets are",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.pos_reopen),
)
def get_location_tablets(id: UUID, s: UserSession) -> TabletStatusList:
    if not may_see_tablets(s.caller.permissions):
        raise forbidden()
    if s.conn.execute("select 1 from public.location where id = %s", (id,)).fetchone() is None:
        raise not_found("location")
    s.conn.execute(f"set local role {BACKEND_ROLE}")
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    try:
        now_row = s.conn.execute("select now()").fetchone()
        # by name, as the answer: a location never pairs this many, the cap only bounds the read
        rows = s.conn.execute(
            """select id, name, paired_at, last_seen_at, outbox_count, outbox_reported_at
               from public.pos_device
               where tenant_id = %s and location_id = %s and revoked_at is null
               order by lower(name), name, paired_at
               limit %s""",
            (s.caller.tenant_id, id, TABLETS_MAX),
        ).fetchall()
    except psycopg.errors.QueryCanceled:
        log.warning("tablets: the read ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    s.conn.execute("set local role authenticated")
    s.conn.execute("set local statement_timeout = default")
    assert now_row is not None
    now = now_row[0]
    seen = [
        DeviceSeen(
            id=r[0],
            name=str(r[1]),
            paired_at=r[2],
            last_seen_at=r[3],
            outbox_count=r[4],
            outbox_reported_at=r[5],
        )
        for r in rows
    ]
    return TabletStatusList(
        location_id=id,
        server_time=now,
        connected_within_seconds=int(CONNECTED_WITHIN.total_seconds()),
        items=tablet_status(seen, now=now, caller_device=s.caller.device_id),
    )
