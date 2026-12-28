"""#1837 (contract v0.213.0, proposed, recommended default "ultima-llamada"): `PUT /v1/pos/kitchen`,
the cook or a manager calls the last call, closes the kitchen or reopens it from a POS device
(docs/tamal/03-api-contract.md section 5.15). As `pos_availability` (a dish's "agotado"):

- **The device is the token's**; the location whose kitchen changes is the device's.
- **Who stands behind it is checked here** (the server secret makes the person's proof key). The
  cook's own PIN session: it must name this device, its proof must check with this device's keys,
  the server must not hold a different or flagged session with its id, and `changed_at` and the
  server's clock now must be inside its window (`kitchen_mark_in_window`). Or a manager's PIN
  typed on the tablet: the proof signs `pin.kitchen_authorization_message`, the person, the
  device, the location, `changed_at`, the state and a last call's minutes, so a proof of a last
  call never passes for a close or a reopening, nor for other minutes. Else `403`.
- **The database checks the person holds `pos.sold_out` at the location** and applies the order
  of the marks (`app.pos_set_kitchen_state`, the rule of `tamal_pos_core.kitchen`): the latest
  `changed_at` stands in any order of arrival; an older one is answered `applied: false` with
  what stands. Safe to send twice. One audit row per applied change says which way it came.
- A `changed_at` more than 5 minutes ahead of the server's clock is `422`, never moved.
- Like the push it never answers `426`: a mark made offline with an old app must still arrive.
"""

import datetime as dt
import logging
from collections.abc import Mapping
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends

from mermia_api.pos import kitchen_reads, push_store
from mermia_api.server_secret import UnknownSecretVersion
from tamal_contracts import pin
from tamal_contracts.common import ErrorResponse
from tamal_contracts.kitchen import KitchenMarkResult, KitchenState, KitchenStateRequest
from tamal_pos_core.availability import kitchen_mark_in_window
from tamal_pos_core.identity import session_is_proven
from tamal_pos_core.kitchen import KitchenMark

from .errors import forbidden, unauthenticated, unavailable
from .pos_availability import _BUSY, _clock_ahead, _stored_session_holds
from .pos_device import (
    BACKEND_ROLE,
    PosClock,
    PosConnection,
    PosSecrets,
    device_revoked,
    device_token,
    secret_version_missing,
    token_hash,
)
from .pos_limits import KitchenDevice

log = logging.getLogger(__name__)

STATEMENT_TIMEOUT = "10s"
LOCK_TIMEOUT = "5s"
RETRY_AFTER = 5
CLOCK_SKEW = dt.timedelta(minutes=5)

router = APIRouter(prefix="/pos", tags=["POS sync"])


def _who(
    conn: PosConnection,
    device: push_store.PushDevice,
    body: KitchenStateRequest,
    keys: Mapping[UUID, bytes],
    received_at: dt.datetime,
) -> UUID:
    """The person the change is credited to, once what stands behind it checks; else `403`. The
    database then checks that they hold `pos.sold_out` at the device's location."""
    session = body.pin_session
    if session is not None:
        if (
            session.device_id != device.device_id
            or not session_is_proven(session, keys)
            or not kitchen_mark_in_window(session.started_at, body.changed_at, received_at)
            or not _stored_session_holds(conn, device.tenant_id, session)
        ):
            raise forbidden()
        return session.staff_id
    # The contract's validator: with no session, a manager's id and proof both come.
    assert body.authorized_by is not None and body.authorization_proof is not None
    key = keys.get(body.authorized_by)
    message = pin.kitchen_authorization_message(
        body.authorized_by,
        device.device_id,
        device.location_id,
        body.changed_at,
        state=body.state.value,
        minutes=body.last_call_minutes(),
    )
    if key is None or not pin.verify(key, message, body.authorization_proof):
        raise forbidden()
    return body.authorized_by


def set_kitchen_state(
    body: KitchenStateRequest,
    secrets: PosSecrets,
    device: KitchenDevice,
    token: Annotated[str, Depends(device_token)],
    conn: PosConnection,
    now: PosClock,
) -> KitchenMarkResult:
    """`last_call` (with `minutes`, 15 when left out), `closed` or `open` for the kitchen of the
    device's location. The person of `pin_session` needs `pos.sold_out` and a session of this
    device whose window holds by the server's clock; or the manager in `authorized_by` needs
    `pos.sold_out` and a proof of this very change. The latest `changed_at` stands, whatever the
    order of arrival: an older one answers `applied: false` with what stands. Safe to send twice.
    A `changed_at` ahead of the server's clock by more than 5 minutes is refused (`422`)."""
    if body.changed_at > now + CLOCK_SKEW:
        raise _clock_ahead()
    session = body.pin_session
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
            known = push_store.identify(conn, device.id, token_hash(token))
            sealed = push_store.sealed_pin_keys(conn, device.id)
            who = _who(conn, known, body, secrets.proof_keys(known, sealed), now)
            # TODO: #1874 refuse a mark stamped ahead across the business-day cutoff.
            row = conn.execute(
                """select state, changed_at, minutes, by, ends_at, applied
                   from app.pos_set_kitchen_state(%s, %s, %s, %s, %s, %s, %s)""",
                (
                    device.id,
                    body.state.value,
                    body.last_call_minutes(),
                    body.changed_at,
                    who,
                    "manager_pin" if session is None else "pin_session",
                    None if session is None else session.id,
                ),
            ).fetchone()
    except push_store.UnknownDevice:  # its token gone between the lookup and the write
        raise unauthenticated() from None
    except (push_store.DeviceRevoked, psycopg.errors.NoDataFound):  # un-paired meanwhile
        raise device_revoked() from None
    except UnknownSecretVersion:
        raise secret_version_missing(device) from None
    except psycopg.errors.InvalidParameterValue:  # a clock ahead of the database's
        # TODO: #1742 its own SQLSTATE: a location's broken time zone is answered as a clock ahead.
        raise _clock_ahead() from None
    except psycopg.errors.InsufficientPrivilege:  # a person who may not, or not at this place
        raise forbidden() from None
    except _BUSY as exc:
        log.warning("pos kitchen: device %s: %s, answered 503", device.id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    assert row is not None
    state, changed_at, minutes, by, ends_at, applied = row
    mark = KitchenMark(KitchenState(state), changed_at, minutes, by)
    document = kitchen_reads.status_document((mark, ends_at))
    return KitchenMarkResult(**document.model_dump(), applied=applied, server_time=now)


router.add_api_route(
    "/kitchen",
    set_kitchen_state,
    methods=["PUT"],
    summary="The cook or a manager calls the last call, closes the kitchen or reopens it",
    responses={
        403: {
            "model": ErrorResponse,
            "description": "`forbidden`: the person may not, or the proof does not check.",
        },
        422: {
            "model": ErrorResponse,
            "description": "`validation_error`: `changed_at` is over 5 minutes ahead.",
        },
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
)
