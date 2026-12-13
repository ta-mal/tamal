"""TM-159: the devices of a restaurant, for the manager's phone (docs/tamal/03-api-contract.md
sections 2 and 5.8).

- `GET /v1/devices`: an owner, admin or manager, on an account session, lists the devices of the
  locations in their scope, un-paired ones included (with `revoked_at`), in pages by id. It reads
  as the account, so `pos_device`'s policy keeps it to the tenant, the claims' locations and
  `devices.manage` (never a PIN session); `location_id` only narrows it. The columns read are
  the contract's `Device`: the token hash and the verifier key's salt are not even readable.
- `DELETE /v1/devices/{id}`: `app.revoke_device` sets `revoked_at` once; from the next request
  on the device's token answers `401 device_revoked` on every `/v1/pos` route, and a push that
  had begun commits first (`20261208160000_device_admin.sql`). `204` also when it was already
  un-paired (nothing changes, no second audit row). Audit row `device.revoked` with the location
  and the device's name. Nothing on the device is deleted: what it had not sent arrives once it is
  paired again with a new QR, flagged `identity_unverified` (contract 5.7, its verifier key is new,
  and the PIN sessions it pushed before no longer stand behind anything). It waits for the
  device's push in flight at most `LOCK_TIMEOUT`, then answers the retryable `503`. A device has
  at most one push running (TM-327, `push_store.PushInFlight`), and pushes that start meanwhile
  wait behind the un-pairing, so a tablet that keeps pushing makes it wait for one push only.

- `PATCH /v1/devices/{id}` (TM-513): `app.rename_device` sets `name` and nothing else, under the
  same permission, scope and lock limits as un-pairing (a push holds the device's row until it
  commits: past `LOCK_TIMEOUT` the answer is the retryable `503`). The name is the contract's
  `DeviceName` (1 to 120 characters, not blank, else `422`), kept as sent. An un-paired device can
  be renamed. One audit row `device.renamed` per rename, the name before and after.

The tenant and the location never come from a body: from the session, and the device's own row.
"""

import logging
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query, Response

from tamal_contracts import identity as i
from tamal_contracts.common import ErrorResponse, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import forbidden, not_found, unavailable
from .pages import CursorParam, Limit, after, page
from .session import UserSession
from .writes import audit

log = logging.getLogger(__name__)

router = APIRouter()

TAG = "Staff and devices"

LOCK_TIMEOUT = "5s"
"""How long an un-pairing waits for the device's push in flight: one at most (TM-327). Pushes that
start later wait behind it (the device's lock), so only the one already running counts. A normal
push ends far inside it; one stretched toward `push_apply.PUSH_TIMEOUT` (8 s) can make an
attempt answer 503, and each retry again waits for one push only."""
STATEMENT_TIMEOUT = "10s"
RETRY_AFTER = 5
"""Seconds the manager's phone waits after a `503`: about one push."""
_BUSY = (
    psycopg.errors.LockNotAvailable,  # 55P03, a push held the device past LOCK_TIMEOUT
    psycopg.errors.QueryCanceled,  # 57014, past STATEMENT_TIMEOUT
)

_DEVICES = """select id, name, location_id, platform::text, app_version, folio_prefix, paired_at,
                     paired_by, last_seen_at, revoked_at, pairing_code_id
              from public.pos_device
              where tenant_id = %(tenant)s and id > %(after)s
                and (%(location)s::uuid is null or location_id = %(location)s::uuid)
                and (not %(active)s or revoked_at is null)
              order by id
              limit %(limit)s"""


def _device(row: tuple[Any, ...], pairing_code_id: UUID | None) -> i.Device:
    return i.Device(
        id=row[0],
        name=row[1],
        location_id=row[2],
        platform=i.DevicePlatform(row[3]),
        app_version=row[4],
        folio_prefix=row[5],
        paired_at=row[6],
        paired_by=row[7],
        last_seen_at=row[8],
        revoked_at=row[9],
        pairing_code_id=pairing_code_id,
    )


@router.get("/devices", tags=[TAG], summary="List paired devices", **perm(P.devices_manage))
def list_devices(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    active: Annotated[
        bool,
        Query(description="`true`: leave out un-paired devices (`revoked_at` set) (#653)."),
    ] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[i.Device]:
    """The devices of the locations you manage, un-paired ones too (with `revoked_at`) unless
    `active=true`."""
    s.require(P.devices_manage)
    rows = s.conn.execute(
        _DEVICES,
        {
            "tenant": s.caller.tenant_id,
            "after": after(cursor),
            "location": location_id,
            "active": active,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([_device(r, r[10]) for r in rows], limit, lambda d: d.id)


_RENAME_ERRORS: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    503: {"model": ErrorResponse, "description": "`unavailable`: a push holds the device; retry."},
}


@router.patch(
    "/devices/{id}",
    tags=[TAG],
    summary="Rename a device",
    description="Changes the name `GET /v1/devices` shows. The device keeps its id, folio "
    "prefix and verifier key, so nothing it had not sent is flagged. An un-paired device can be "
    "renamed too. Last write wins: `Device` has no version, and a name is cosmetic.",
    responses=_RENAME_ERRORS,
    **perm(P.devices_manage),
)
def rename_device(id: UUID, body: i.DeviceUpdate, s: UserSession) -> i.Device:
    s.require(P.devices_manage)
    s.conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    try:
        row = s.conn.execute(
            "select * from app.rename_device(%s, %s)",
            (id, body.name),
        ).fetchone()
    except psycopg.errors.InsufficientPrivilege:
        raise forbidden() from None
    except psycopg.errors.NoDataFound:
        raise not_found("device") from None
    except _BUSY as exc:
        log.warning("device %s: renaming, answered 503 (%s)", id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    assert row is not None
    # #653: the device's QR (rename_device answers the other columns; the device is in scope).
    # #678: the caller's tenant too, a second safeguard beside the row policy.
    qr_row = s.conn.execute(
        "select pairing_code_id from public.pos_device where tenant_id = %s and id = %s",
        (s.caller.tenant_id, id),
    ).fetchone()
    device = _device(row[1:], None if qr_row is None else qr_row[0])
    audit(
        s,
        "device.renamed",
        "pos_device",
        id,
        before={"name": row[0]},
        after={"name": device.name, "location_id": str(device.location_id)},
    )
    return device


@router.delete(
    "/devices/{id}",
    tags=[TAG],
    status_code=204,
    summary="Un-pair a device",
    description="Its token answers `401 device_revoked` from the next request on. Nothing "
    "on the device is deleted; what it had not sent arrives when it is paired again.",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.devices_manage),
)
def revoke_device(id: UUID, s: UserSession) -> Response:
    s.require(P.devices_manage)
    s.conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    try:
        row = s.conn.execute(
            "select changed, revoked_at, location_id, device_name from app.revoke_device(%s)",
            (id,),
        ).fetchone()
    except psycopg.errors.InsufficientPrivilege:
        raise forbidden() from None
    except psycopg.errors.NoDataFound:
        raise not_found("device") from None
    except _BUSY as exc:
        log.warning("device %s: un-pairing %s, answered 503", id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    assert row is not None
    if row[0]:
        audit(
            s,
            "device.revoked",
            "pos_device",
            id,
            before={"revoked_at": None},
            after={"revoked_at": row[1].isoformat(), "location_id": str(row[2]), "name": row[3]},
        )
    return Response(status_code=204)
