"""#1923 (contract v0.258.0, proposed, recommended default "apartar-mesa", waiter loop r75):
`PUT /v1/pos/tables/{table_id}/marks`, a free table held for a reservation or put out of service
from a POS device (docs/tamal/03-api-contract.md section 5.15).

- **The device is the token's**; the tenant and the location are the device's. A table that is
  not an active one of the device's location is `404`, as another tenant's would be.
- **The PIN session of the person at the screen** stands behind the change: it must name this
  device, its proof must check with this device's keys, the server must not hold a different or
  flagged session with its id, and `changed_at` and the server's clock now must be inside its
  window (`tamal_pos_core.availability.kitchen_mark_in_window`, the rule a cook's mark of a dish
  uses: a tablet cannot choose the server's clock). Else `403`.
- **Who may** (`app.pos_set_table_mark`): `pos.sell` to hold a table or take the hold off,
  `pos.void` to put it out of service or back, at the device's location. Else `403`.
- **The clock decides** each fact apart: an older change answers `applied: false` with what
  stands. Safe to send twice; a tablet that was offline sends its marks later.
- The name is personal data: it is never logged, and the audit row says only whether there is one.
- Like the push it never answers `426`: a mark made offline with an old app must still arrive.
"""

import datetime as dt
import logging
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends

from mermia_api.pos import push_store
from mermia_api.pos.table_marks import table_hold, table_service
from mermia_api.server_secret import UnknownSecretVersion
from tamal_contracts.common import ErrorResponse
from tamal_contracts.table_marks import TableMarkRequest, TableMarks
from tamal_pos_core.availability import kitchen_mark_in_window
from tamal_pos_core.identity import session_is_proven

from .errors import forbidden, not_found, unauthenticated, unavailable
from .pos_availability import (
    _BUSY,
    CLOCK_SKEW,
    LOCK_TIMEOUT,
    RETRY_AFTER,
    STATEMENT_TIMEOUT,
    _clock_ahead,
    _stored_session_holds,
)
from .pos_device import (
    BACKEND_ROLE,
    PosConnection,
    PosSecrets,
    device_revoked,
    device_token,
    secret_version_missing,
    token_hash,
)
from .pos_limits import TableMarksDevice

log = logging.getLogger(__name__)

router = APIRouter(prefix="/pos", tags=["POS sync"])


def set_table_mark(
    table_id: UUID,
    body: TableMarkRequest,
    secrets: PosSecrets,
    device: TableMarksDevice,
    token: Annotated[str, Depends(device_token)],
    conn: PosConnection,
) -> TableMarks:
    """The person of `pin_session` needs `pos.sell` for a hold and `pos.void` for the service,
    and a session of this device whose window holds by the server's clock. The latest
    `changed_at` wins, whatever the order of arrival; safe to send twice. A `changed_at` more
    than 5 minutes ahead of the server's clock is refused (`422`)."""
    received_at = dt.datetime.now(dt.UTC)
    if body.changed_at > received_at + CLOCK_SKEW:
        raise _clock_ahead()
    session = body.pin_session
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
            known = push_store.identify(conn, device.id, token_hash(token))
            sealed = push_store.sealed_pin_keys(conn, device.id)
            keys = secrets.proof_keys(known, sealed)
            if (
                session.device_id != device.id
                or not session_is_proven(session, keys)
                or not kitchen_mark_in_window(session.started_at, body.changed_at, received_at)
                or not _stored_session_holds(conn, known.tenant_id, session)
            ):
                raise forbidden()
            row = conn.execute(
                """select held, held_for, hold_name, hold_changed_at, hold_by,
                          out_of_service, service_changed_at, service_by, applied
                   from app.pos_set_table_mark(%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (
                    device.id,
                    table_id,
                    body.kind.value,
                    body.on,
                    body.held_for,
                    body.name,
                    body.changed_at,
                    session.staff_id,
                    session.id,
                ),
            ).fetchone()
    except push_store.UnknownDevice:  # its token gone between the lookup and the write
        raise unauthenticated() from None
    except push_store.DeviceRevoked:
        raise device_revoked() from None
    except UnknownSecretVersion:
        raise secret_version_missing(device) from None
    except psycopg.errors.InvalidParameterValue:  # a clock ahead of the server's
        raise _clock_ahead() from None
    except psycopg.errors.InsufficientPrivilege:  # a person who may not, or not at this place
        raise forbidden() from None
    except psycopg.errors.NoDataFound:  # not a table here, or the device was un-paired
        raise not_found("table") from None
    except _BUSY as exc:
        # Never the body: the name is personal data.
        log.warning("pos table marks: device %s: %s, answered 503", device.id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    assert row is not None
    return TableMarks(
        table_id=table_id,
        hold=table_hold(row[0:5]),
        service=table_service(row[5:8]),
        applied=row[8],
    )


router.add_api_route(
    "/tables/{table_id}/marks",
    set_table_mark,
    methods=["PUT"],
    summary="Hold a free table for a reservation, or put it out of service, from a POS device",
    responses={
        403: {
            "model": ErrorResponse,
            "description": "`forbidden`: the person may not, or the PIN session does not check.",
        },
        404: {"model": ErrorResponse, "description": "`not_found`: no such table here."},
        422: {
            "model": ErrorResponse,
            "description": "`validation_error`: `changed_at` is over 5 minutes ahead.",
        },
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
)
