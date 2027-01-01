"""#1244: a manager marks a dish sold out ("agotado") from a POS device (contract v0.58.0).

One fact with its own clock: the change with the latest `changed_at` wins, in any order of
arrival. The dish row changes like a back-office edit, so every device sees it in its next pull.

#1664 (contract v0.145.0, proposed, "cocina-agota"): a cook marks it from Cocina with their own PIN
session and no manager's PIN; the person needs `pos.sold_out` either way.

#1728 (contract v0.178.0, proposed, "agotado-por-hoy"): a mark "Por hoy" (`until: day_end`, the
default) ends at the start of the demo location's next business day; the dish's document carries
`sold_out` (who, since, until when) and the answer reads `is_available` on the server's clock.
"""

import datetime as dt
from dataclasses import replace
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from tamal_contracts import pin
from tamal_contracts.availability import (
    ItemAvailability,
    ItemAvailabilityRequest,
    SoldOut,
    SoldOutUntil,
    proof_subject,
)
from tamal_contracts.catalog import MenuItem
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.permissions import Permission as P
from tamal_mock_api.devices import DEVICES, Caller, proof_keys
from tamal_mock_api.kit import ApiError, DeviceAuth, device_bearer, forbidden, not_found
from tamal_mock_api.state import STATE
from tamal_pos_core.availability import (
    Mark,
    kitchen_mark_in_window,
    mark_stands,
    shown_available,
    sold_out_ends_at,
)
from tamal_pos_core.identity import session_is_proven

device = APIRouter(prefix="/v1/pos", tags=["POS sync"], dependencies=[Depends(device_bearer)])

CLOCK_SKEW_TOLERANCE = dt.timedelta(minutes=5)


def _caller(auth: DeviceAuth, request: Request) -> Caller:
    """#1768: with the request's `X-Mock-Scope`, whose team (`roster.py`) it sees."""
    found = DEVICES.caller(auth.credentials if auth else None)
    return replace(found, scope=request.headers.get("x-mock-scope"))


def _who(menu_item_id: UUID, body: ItemAvailabilityRequest, caller: Caller) -> UUID:
    """The person the mark is credited to, once their proof checks (#1664: or their PIN session),
    as the real API checks it; else `403`."""
    # #1768: the team of the caller's scope (`roster.py`), as Personal left it
    keys = proof_keys(caller.verifier_key, caller.scope) if caller.paired else None
    session = body.pin_session
    if session is not None:
        if session.device_id != caller.device.id:
            raise forbidden()
        if keys is not None:
            known = session.staff_id in keys  # a made-up id is never kept
            if known:
                DEVICES.proof_gate(caller.device.id, session.staff_id)  # #2190
            if not session_is_proven(session, keys):
                if known:
                    DEVICES.proof_failed(caller.device.id, session.staff_id)
                raise forbidden()
        if not kitchen_mark_in_window(session.started_at, body.changed_at, dt.datetime.now(dt.UTC)):
            raise forbidden()
        return session.staff_id
    assert body.authorized_by is not None and body.authorization_proof is not None
    if keys is not None:
        message = pin.authorization_message(
            body.authorized_by,
            caller.device.id,
            proof_subject(body.is_available, body.until),
            menu_item_id,
            body.changed_at,
        )
        key = keys.get(body.authorized_by)
        if key is not None:
            DEVICES.proof_gate(caller.device.id, body.authorized_by)  # #2190
        if key is None or not pin.verify(key, message, body.authorization_proof):
            if key is not None:
                DEVICES.proof_failed(caller.device.id, body.authorized_by)
            raise forbidden()
    return body.authorized_by


@device.put(
    "/menu-items/{menu_item_id}/availability",
    summary="A manager, or the cook, marks a dish sold out, or back, from a POS device",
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
    """The person in `authorized_by` needs `pos.sold_out` and a proof for this dish, this value
    and `changed_at`; #1664: or the person of `pin_session` needs `pos.sold_out` and a session of
    this device whose window holds. The latest `changed_at` wins, whatever the order of arrival:
    an older one answers `applied: false` with what stands. Safe to send twice. A `changed_at`
    ahead of the server's clock by more than 5 minutes is refused (`422`)."""
    item = next((m for m in STATE.full_menu() if m.id == menu_item_id), None)
    if item is None:
        raise not_found("menu item")
    who = _who(menu_item_id, body, caller)
    # #1768: anyone on the team now (a manager added in Personal too); one given up may not
    may = STATE.roster.permissions(caller.scope).get(who)
    if may is None or P.pos_sold_out not in may:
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
    # The latest clock stands; an equal clock: sold out wins, then (#1728) "Hasta que lo quite"
    # over "Por hoy", then the greater person, whatever arrived first (the rule of
    # `tamal_pos_core.availability`, the database's too).
    mark = Mark(body.is_available, at, body.until, None if body.is_available else who)
    standing = None if held is None else _held(item, held)
    if held is not None and standing is not None and not mark_stands(standing, mark):
        return _answer(item, held, applied=False, now=now)
    # The same mark again (each stands over the other) changes nothing, so no new version.
    if standing is None or not mark_stands(mark, standing):
        sold_out = None
        if not body.is_available:
            here = STATE.location[1]
            ends = (
                sold_out_ends_at(at, here.timezone, here.business_day_cutoff)
                if body.until is SoldOutUntil.day_end
                else None
            )
            sold_out = SoldOut(since=at, ends_at=ends, by=who)
        item = item.model_copy(update={"is_available": body.is_available, "sold_out": sold_out})
        STATE.change_menu_item(item)
    STATE.availability_clock[menu_item_id] = at
    return _answer(item, at, applied=True, now=now)


def _held(item: MenuItem, clock: dt.datetime) -> Mark:
    """The mark that stands for the dish, from its document (a back office mark, or one with no
    `sold_out`, lasts until put back)."""
    out = item.sold_out
    if item.is_available or out is None:
        return Mark(item.is_available, clock, SoldOutUntil.removed, None)
    until = SoldOutUntil.removed if out.ends_at is None else SoldOutUntil.day_end
    return Mark(False, clock, until, out.by)


def _answer(
    item: MenuItem, clock: dt.datetime, *, applied: bool, now: dt.datetime
) -> ItemAvailability:
    """What stands, as of the server's clock (#1728: a mark "Por hoy" that ended reads true)."""
    ends = None if item.sold_out is None else item.sold_out.ends_at
    available = shown_available(item.is_available, ends, now)
    return ItemAvailability(
        menu_item_id=item.id,
        is_available=available,
        changed_at=clock,
        applied=applied,
        sold_out=None if available else item.sold_out,
    )
