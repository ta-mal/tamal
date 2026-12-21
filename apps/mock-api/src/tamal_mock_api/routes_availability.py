"""#1244: a manager marks a dish sold out ("agotado") from a POS device (contract v0.58.0).

One fact with its own clock: the change with the latest `changed_at` wins, in any order of
arrival. The dish row changes like a back-office edit, so every device sees it in its next pull.
"""

import datetime as dt
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends

from tamal_contracts import pin
from tamal_contracts.availability import (
    ItemAvailability,
    ItemAvailabilityRequest,
    proof_subject,
)
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_mock_api import demo
from tamal_mock_api.devices import DEVICES, Caller, proof_keys
from tamal_mock_api.kit import ApiError, DeviceAuth, device_bearer, forbidden, not_found
from tamal_mock_api.state import STATE

device = APIRouter(prefix="/v1/pos", tags=["POS sync"], dependencies=[Depends(device_bearer)])

CLOCK_SKEW_TOLERANCE = dt.timedelta(minutes=5)


def _caller(auth: DeviceAuth) -> Caller:
    return DEVICES.caller(auth.credentials if auth else None)


@device.put(
    "/menu-items/{menu_item_id}/availability",
    summary="A manager marks a dish sold out, or back, from a POS device",
    responses={
        403: {
            "model": ErrorResponse,
            "description": "`forbidden`: the person may not, or the proof does not check.",
        },
        404: {"model": ErrorResponse, "description": "`not_found`: no such dish at this location."},
        422: {
            "model": ErrorResponse,
            "description": "`validation_error`: `changed_at` is over 5 minutes ahead.",
        },
    },
)
def set_item_availability(
    menu_item_id: UUID,
    body: ItemAvailabilityRequest,
    caller: Annotated[Caller, Depends(_caller)],
) -> ItemAvailability:
    """The person in `authorized_by` needs `pos.void` and a proof for this dish, this value and
    `changed_at`. The latest `changed_at` wins, whatever the order of arrival: an older one
    answers `applied: false` with what stands. Safe to send twice. A `changed_at` ahead of the
    server's clock by more than 5 minutes is refused (`422`)."""
    item = next((m for m in STATE.menu_items() if m.id == menu_item_id), None)
    if item is None:
        raise not_found("menu item")
    manager = next((s for s in demo.POS_STAFF if s.id == body.authorized_by), None)
    if manager is None or P.pos_void not in manager.permissions:
        raise forbidden()
    if caller.paired:
        message = pin.authorization_message(
            body.authorized_by,
            caller.device.id,
            proof_subject(body.is_available),
            menu_item_id,
            body.changed_at,
        )
        key = proof_keys(caller.verifier_key).get(body.authorized_by)
        if key is None or not pin.verify(key, message, body.authorization_proof):
            raise forbidden()
    now = dt.datetime.now(dt.UTC)
    if body.changed_at > now + CLOCK_SKEW_TOLERANCE:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "changed_at is more than 5 minutes ahead of the server's clock.",
            "La hora de la tablet va adelantada. Corrígela e inténtalo de nuevo.",
        )
    at = body.changed_at
    held = STATE.availability_clock.get(menu_item_id)
    # An equal clock with another value: sold out wins, whatever arrived first.
    if (
        held is not None
        and (held > at or (held == at and body.is_available))
        and item.is_available != body.is_available
    ):
        return ItemAvailability(
            menu_item_id=menu_item_id,
            is_available=item.is_available,
            changed_at=held,
            applied=False,
        )
    if held is not None and held > at:  # the same value, an older clock: nothing changes
        return ItemAvailability(
            menu_item_id=menu_item_id,
            is_available=item.is_available,
            changed_at=held,
            applied=False,
        )
    if item.is_available != body.is_available:
        STATE.change_menu_item(item.model_copy(update={"is_available": body.is_available}))
    STATE.availability_clock[menu_item_id] = at
    return ItemAvailability(
        menu_item_id=menu_item_id, is_available=body.is_available, changed_at=at, applied=True
    )
