"""#1244: `PUT /v1/pos/menu-items/{menu_item_id}/availability`, a manager marks a dish sold out
("agotado"), or back, from a POS device (docs/tamal/03-api-contract.md, v0.58.0).

- **The device is the token's**; the tenant and the location are the device's. A dish sold at no
  place of the device's location is `404`, as another tenant's would be.
- **The manager's PIN proof is checked here** (the server secret is needed to make the person's
  proof key): the message signs the person, the device, the subject (`item_sold_out` or
  `item_available`, so a proof for one never does the other), the dish and `changed_at`. A proof
  that does not check, or a person who may not (`pos.sold_out` since v0.145.0, at this location),
  is `403`.
- **#1664 (v0.145.0, proposed, "cocina-agota"): or the cook's own PIN session.** A person who
  holds `pos.sold_out` marks from Cocina with no manager's PIN: the body carries the PIN session
  they typed their PIN in. It must name this device, its proof must check with this device's keys
  (`tamal_pos_core.identity.session_is_proven`), the server must not hold a different or flagged
  session with its id, and `changed_at` and the server's clock now must be inside its window
  (`tamal_pos_core.availability.kitchen_mark_in_window`: a tablet cannot choose the server's
  clock). Else `403`. The audit row names the session's person.
- **The clock decides** (`app.pos_set_item_availability`): the change with the latest
  `changed_at` wins in any order of arrival; an older one is answered `applied: false` with what
  stands. So the route is safe to send twice and a tablet that was offline sends its marks later.
- Like the push it never answers `426`: a mark made offline with an old app must still arrive.
- **#1728 (v0.172.0, proposed, "agotado-por-hoy"): "Por hoy" or "Hasta que lo quite".** `until`
  (default `day_end`) goes to the database, which writes when a mark "Por hoy" ends (the start of
  the location's next business day); the answer's `is_available` is as of the server's clock and
  `sold_out` says who, since when and until when. A manager's proof of "Hasta que lo quite" signs
  `item_sold_out_kept`. The audit row says which way the mark came (#1671).
"""

import datetime as dt
import logging
from collections.abc import Mapping
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends

from mermia_api.pos import push_store
from mermia_api.server_secret import UnknownSecretVersion
from tamal_contracts import pin
from tamal_contracts.availability import (
    ItemAvailability,
    ItemAvailabilityRequest,
    SoldOut,
    proof_subject,
)
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.pos import PinSession, SyncFlag
from tamal_pos_core.availability import kitchen_mark_in_window, shown_available
from tamal_pos_core.identity import session_is_proven

from .errors import ApiError, forbidden, not_found, unauthenticated, unavailable
from .pos_device import (
    BACKEND_ROLE,
    PosConnection,
    PosSecrets,
    device_revoked,
    device_token,
    secret_version_missing,
    token_hash,
)
from .pos_limits import AvailabilityDevice

log = logging.getLogger(__name__)

STATEMENT_TIMEOUT = "10s"
LOCK_TIMEOUT = "5s"
RETRY_AFTER = 5

_BUSY = (
    psycopg.errors.LockNotAvailable,
    psycopg.errors.QueryCanceled,
    psycopg.errors.DeadlockDetected,
    psycopg.errors.SerializationFailure,
)

CLOCK_SKEW = dt.timedelta(minutes=5)

router = APIRouter(prefix="/pos", tags=["POS sync"])


def _clock_ahead() -> ApiError:
    return ApiError(
        422,
        ErrorCode.validation_error,
        "changed_at is more than 5 minutes ahead of the server's clock.",
        "La hora de la tablet va adelantada. Corrígela e inténtalo de nuevo.",
    )


def _stored_session_holds(conn: PosConnection, tenant_id: UUID, session: PinSession) -> bool:
    """False when the server holds a session with this id that is not this one, or flagged
    `identity_unverified`, as `POST /v1/pos/sessions` reads it; true when it holds none."""
    row = conn.execute(
        """select tenant_id, staff_id, device_id, started_at, proof, flags
           from public.pos_pin_session where id = %s""",
        (session.id,),
    ).fetchone()
    if row is None:
        return True
    same = (row[0], row[1], row[2], row[3], row[4]) == (
        tenant_id,
        session.staff_id,
        session.device_id,
        session.started_at,
        session.proof,
    )
    return same and SyncFlag.identity_unverified.value not in (row[5] or [])


def _who(
    conn: PosConnection,
    tenant_id: UUID,
    device_id: UUID,
    menu_item_id: UUID,
    body: ItemAvailabilityRequest,
    keys: Mapping[UUID, bytes],
    received_at: dt.datetime,
) -> UUID:
    """The person the mark is credited to, once what stands behind it checks; else `403`. The
    database then checks that they hold `pos.sold_out` at the device's location."""
    session = body.pin_session
    if session is not None:
        if (
            session.device_id != device_id
            or not session_is_proven(session, keys)
            or not kitchen_mark_in_window(session.started_at, body.changed_at, received_at)
            or not _stored_session_holds(conn, tenant_id, session)
        ):
            raise forbidden()
        return session.staff_id
    # The contract's validator: with no session, a manager's id and proof both come.
    assert body.authorized_by is not None and body.authorization_proof is not None
    key = keys.get(body.authorized_by)
    message = pin.authorization_message(
        body.authorized_by,
        device_id,
        proof_subject(body.is_available, body.until),
        menu_item_id,
        body.changed_at,
    )
    if key is None or not pin.verify(key, message, body.authorization_proof):
        raise forbidden()
    return body.authorized_by


def set_item_availability(
    menu_item_id: UUID,
    body: ItemAvailabilityRequest,
    secrets: PosSecrets,
    device: AvailabilityDevice,
    token: Annotated[str, Depends(device_token)],
    conn: PosConnection,
) -> ItemAvailability:
    """The person in `authorized_by` needs `pos.sold_out` and a proof for this dish, this value
    and `changed_at`; or (#1664) the person of `pin_session` needs `pos.sold_out` and a session of
    this device whose window holds by the server's clock. The latest `changed_at` wins, whatever
    the order of arrival; safe to send twice. A `changed_at` more than 5 minutes ahead of the
    server's clock is refused (`422`)."""
    received_at = dt.datetime.now(dt.UTC)
    if body.changed_at > received_at + CLOCK_SKEW:
        raise _clock_ahead()
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
            known = push_store.identify(conn, device.id, token_hash(token))
            sealed = push_store.sealed_pin_keys(conn, device.id)
            keys = secrets.proof_keys(known, sealed)
            who = _who(conn, known.tenant_id, device.id, menu_item_id, body, keys, received_at)
            # #1671: the audit row says which way the mark came, and which PIN session.
            session = body.pin_session
            row = conn.execute(
                """select is_available, changed_at, applied, sold_out_until, sold_out_by
                   from app.pos_set_item_availability(%s, %s, %s, %s, %s, %s, %s, %s)""",
                (
                    device.id,
                    menu_item_id,
                    body.is_available,
                    body.changed_at,
                    who,
                    body.until.value,
                    "manager_pin" if session is None else "pin_session",
                    None if session is None else session.id,
                ),
            ).fetchone()
    except push_store.UnknownDevice:  # its token gone between the lookup and the write
        raise unauthenticated() from None
    except push_store.DeviceRevoked:
        raise device_revoked() from None
    except UnknownSecretVersion:
        raise secret_version_missing(device) from None
    except psycopg.errors.InvalidParameterValue:  # a clock ahead of the server's
        # TODO: #1742 its own SQLSTATE: a location's broken time zone is answered as a clock ahead.
        raise _clock_ahead() from None
    except psycopg.errors.InsufficientPrivilege:  # a person who may not, or not at this place
        raise forbidden() from None
    except psycopg.errors.NoDataFound:  # the dish is not sold here, or the device was un-paired
        raise not_found("menu item") from None
    except _BUSY as exc:
        log.warning("pos availability: device %s: %s, answered 503", device.id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    assert row is not None
    held, changed_at, applied, ends_at, by = row
    # #1728: as of the server's clock: a mark "Por hoy" of an earlier business day reads for sale.
    is_available = shown_available(held, ends_at, dt.datetime.now(dt.UTC))
    return ItemAvailability(
        menu_item_id=menu_item_id,
        is_available=is_available,
        changed_at=changed_at,
        applied=applied,
        sold_out=None if is_available else SoldOut(since=changed_at, ends_at=ends_at, by=by),
    )


router.add_api_route(
    "/menu-items/{menu_item_id}/availability",
    set_item_availability,
    methods=["PUT"],
    summary="A manager, or the cook, marks a dish sold out, or back, from a POS device",
    responses={
        403: {
            "model": ErrorResponse,
            "description": "`forbidden`: the person may not, or the proof does not check.",
        },
        404: {"model": ErrorResponse, "description": "`not_found`: not sold at this location."},
        422: {
            "model": ErrorResponse,
            "description": "`validation_error`: `changed_at` is over 5 minutes ahead.",
        },
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
)
