"""#1837 (contract v0.245.0, proposed, "ultima-llamada"): `PUT /v1/pos/kitchen`, the cook or a
manager calls the last call, closes the kitchen or reopens it from a POS device.

As the real API: the person of the PIN session (or the manager whose PIN proof signs the change)
needs `pos.sold_out`; the latest `changed_at` stands in any order of arrival; a `changed_at` more
than 5 minutes ahead of the server's clock is `422`. The mark is kept per `X-Mock-Scope`
(`kitchen.py`).
"""

import datetime as dt
from uuid import UUID

from fastapi import APIRouter, Depends

from tamal_contracts import pin
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.kitchen import KitchenMarkResult, KitchenStateRequest
from tamal_contracts.permissions import Permission as P
from tamal_mock_api.devices import Caller, proof_keys
from tamal_mock_api.kit import ApiError, device_bearer, forbidden
from tamal_mock_api.kitchen import document
from tamal_mock_api.routes_pos import ThisDevice
from tamal_mock_api.state import STATE
from tamal_pos_core.availability import kitchen_mark_in_window
from tamal_pos_core.identity import session_is_proven
from tamal_pos_core.kitchen import KitchenMark

device = APIRouter(prefix="/v1/pos", tags=["POS sync"], dependencies=[Depends(device_bearer)])

CLOCK_SKEW_TOLERANCE = dt.timedelta(minutes=5)


def _who(body: KitchenStateRequest, caller: Caller, now: dt.datetime) -> UUID:
    """The person the change is credited to, once their PIN session (or a manager's proof)
    checks, as the real API checks it; else `403`."""
    keys = proof_keys(caller.verifier_key, caller.scope) if caller.paired else None
    session = body.pin_session
    if session is not None:
        if session.device_id != caller.device.id:
            raise forbidden()
        if keys is not None and not session_is_proven(session, keys):
            raise forbidden()
        if not kitchen_mark_in_window(session.started_at, body.changed_at, now):
            raise forbidden()
        return session.staff_id
    assert body.authorized_by is not None and body.authorization_proof is not None
    if keys is not None:
        message = pin.kitchen_authorization_message(
            body.authorized_by,
            caller.device.id,
            caller.device.location_id,
            body.changed_at,
            state=body.state.value,
            minutes=body.last_call_minutes(),
        )
        key = keys.get(body.authorized_by)
        if key is None or not pin.verify(key, message, body.authorization_proof):
            raise forbidden()
    return body.authorized_by


@device.put(
    "/kitchen",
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
def set_kitchen_state(body: KitchenStateRequest, caller: ThisDevice) -> KitchenMarkResult:
    """`last_call` (with `minutes`, 15 when left out), `closed` or `open` for the kitchen of the
    device's location. The person of `pin_session` needs `pos.sold_out` and a session of this
    device whose window holds by the server's clock; or the manager in `authorized_by` needs
    `pos.sold_out` and a proof of this very change. The latest `changed_at` stands, whatever the
    order of arrival: an older one answers `applied: false` with what stands. Safe to send twice.
    A `changed_at` ahead of the server's clock by more than 5 minutes is refused (`422`)."""
    now = dt.datetime.now(dt.UTC)
    if body.changed_at > now + CLOCK_SKEW_TOLERANCE:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "changed_at is more than 5 minutes ahead of the server's clock.",
            "La hora de la tablet va adelantada. Corrígela e inténtalo de nuevo.",
        )
    who = _who(body, caller, now)
    if P.pos_sold_out not in STATE.roster.permissions(caller.scope).get(who, frozenset()):
        raise forbidden()
    incoming = KitchenMark(body.state, body.changed_at, body.last_call_minutes(), who)
    mark, ends, applied = STATE.kitchen.mark(caller.scope, incoming, STATE.location[1])
    return KitchenMarkResult(**document(mark, ends).model_dump(), applied=applied, server_time=now)
