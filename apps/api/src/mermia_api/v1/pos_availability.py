"""#1244: `PUT /v1/pos/menu-items/{menu_item_id}/availability`, a manager marks a dish sold out
("agotado"), or back, from a POS device (docs/tamal/03-api-contract.md, v0.58.0).

- **The device is the token's**; the tenant and the location are the device's. A dish sold at no
  place of the device's location is `404`, as another tenant's would be.
- **The manager's PIN proof is checked here** (the server secret is needed to make the person's
  proof key): the message signs the person, the device, the subject (`item_sold_out` or
  `item_available`, so a proof for one never does the other), the dish and `changed_at`. A proof
  that does not check, or a person who may not (`pos.void`, at this location), is `403`.
- **The clock decides** (`app.pos_set_item_availability`): the change with the latest
  `changed_at` wins in any order of arrival; an older one is answered `applied: false` with what
  stands. So the route is safe to send twice and a tablet that was offline sends its marks later.
- Like the push it never answers `426`: a mark made offline with an old app must still arrive.
"""

import datetime as dt
import logging
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends

from mermia_api.pos import push_store
from mermia_api.server_secret import UnknownSecretVersion
from tamal_contracts import pin
from tamal_contracts.availability import ItemAvailability, ItemAvailabilityRequest, proof_subject
from tamal_contracts.common import ErrorCode, ErrorResponse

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


def set_item_availability(
    menu_item_id: UUID,
    body: ItemAvailabilityRequest,
    secrets: PosSecrets,
    device: AvailabilityDevice,
    token: Annotated[str, Depends(device_token)],
    conn: PosConnection,
) -> ItemAvailability:
    """The person in `authorized_by` needs `pos.void` and a proof for this dish, this value and
    `changed_at`. The latest `changed_at` wins, whatever the order of arrival; safe to send
    twice. A `changed_at` more than 5 minutes ahead of the server's clock is refused (`422`)."""
    if body.changed_at > dt.datetime.now(dt.UTC) + CLOCK_SKEW:
        raise _clock_ahead()
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
            known = push_store.identify(conn, device.id, token_hash(token))
            sealed = push_store.sealed_pin_keys(conn, device.id)
            key = secrets.proof_keys(known, sealed).get(body.authorized_by)
            message = pin.authorization_message(
                body.authorized_by,
                device.id,
                proof_subject(body.is_available),
                menu_item_id,
                body.changed_at,
            )
            if key is None or not pin.verify(key, message, body.authorization_proof):
                raise forbidden()
            row = conn.execute(
                "select * from app.pos_set_item_availability(%s, %s, %s, %s, %s)",
                (device.id, menu_item_id, body.is_available, body.changed_at, body.authorized_by),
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
    except psycopg.errors.NoDataFound:  # the dish is not sold here, or the device was un-paired
        raise not_found("menu item") from None
    except _BUSY as exc:
        log.warning("pos availability: device %s: %s, answered 503", device.id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    assert row is not None
    is_available, changed_at, applied = row
    return ItemAvailability(
        menu_item_id=menu_item_id, is_available=is_available, changed_at=changed_at, applied=applied
    )


router.add_api_route(
    "/menu-items/{menu_item_id}/availability",
    set_item_availability,
    methods=["PUT"],
    summary="A manager marks a dish sold out, or back, from a POS device",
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
