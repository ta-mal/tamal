"""#1923 (contract v0.246.0, proposed, recommended default "apartar-mesa"): a free table held for
a reservation, or out of service, from a POS device (contract section 5.15).

Two facts of the table, each with its own clock: the change with the latest `changed_at` wins, in
any order of arrival (`tamal_pos_core.table_marks`). The person of the PIN session needs
`pos.sell` to hold a table or take the hold off, `pos.void` to put it out of service or back.
The table changes like a back-office edit, so every device sees it in its next pull.
"""

import datetime as dt
from dataclasses import replace
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from tamal_contracts.catalog import Table, TableHold, TableService
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.table_marks import TableMarkKind, TableMarkRequest, TableMarks, permission_for
from tamal_mock_api.devices import DEVICES, Caller, proof_keys
from tamal_mock_api.kit import ApiError, DeviceAuth, device_bearer, forbidden, not_found
from tamal_mock_api.state import STATE
from tamal_pos_core.availability import kitchen_mark_in_window
from tamal_pos_core.identity import session_is_proven
from tamal_pos_core.table_marks import HoldMark, ServiceMark, hold_stands, service_stands

device = APIRouter(prefix="/v1/pos", tags=["POS sync"], dependencies=[Depends(device_bearer)])

CLOCK_SKEW_TOLERANCE = dt.timedelta(minutes=5)


def _caller(auth: DeviceAuth, request: Request) -> Caller:
    """With the request's `X-Mock-Scope`, whose team (`roster.py`) it sees (#1768)."""
    found = DEVICES.caller(auth.credentials if auth else None)
    return replace(found, scope=request.headers.get("x-mock-scope"))


def _who(body: TableMarkRequest, caller: Caller) -> UUID:
    """The person of the PIN session, once it checks as the real API checks it; else `403`."""
    keys = proof_keys(caller.verifier_key, caller.scope) if caller.paired else None
    session = body.pin_session
    if session.device_id != caller.device.id:
        raise forbidden()
    if keys is not None and not session_is_proven(session, keys):
        raise forbidden()
    if not kitchen_mark_in_window(session.started_at, body.changed_at, dt.datetime.now(dt.UTC)):
        raise forbidden()
    return session.staff_id


def _hold_mark(hold: TableHold) -> HoldMark:
    return HoldMark(hold.held, hold.changed_at, hold.held_for, hold.name, hold.by)


def _service_mark(service: TableService) -> ServiceMark:
    return ServiceMark(service.out_of_service, service.changed_at, service.by)


@device.put(
    "/tables/{table_id}/marks",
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
    },
)
def set_table_mark(
    table_id: UUID,
    body: TableMarkRequest,
    caller: Annotated[Caller, Depends(_caller)],
) -> TableMarks:
    """The person of `pin_session` needs `pos.sell` for a hold, `pos.void` for the service, and
    a session of this device whose window holds by the server's clock. The latest `changed_at`
    wins, whatever the order of arrival: an older one answers `applied: false` with what stands.
    Safe to send twice. A `changed_at` over 5 minutes ahead of the server's clock: `422`."""
    table = next((t for t in STATE.tables() if t.id == table_id and t.is_active), None)
    if table is None:
        raise not_found("table")
    who = _who(body, caller)
    may = STATE.roster.permissions(caller.scope).get(who)
    if may is None or permission_for(body.kind) not in may:
        raise forbidden()
    if body.changed_at > dt.datetime.now(dt.UTC) + CLOCK_SKEW_TOLERANCE:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "changed_at is more than 5 minutes ahead of the server's clock.",
            "La hora de la tablet va adelantada. Corrígela e inténtalo de nuevo.",
        )
    applied, changed = _apply(table, body, who)
    if changed is not None:
        STATE.change_table(changed)
        table = changed
    return TableMarks(table_id=table.id, hold=table.hold, service=table.service, applied=applied)


def _apply(table: Table, body: TableMarkRequest, who: UUID) -> tuple[bool, Table | None]:
    """Whether the change stands, and the table to store when it changes anything."""
    if body.kind is TableMarkKind.hold:
        hold = TableHold(
            held=body.on,
            held_for=body.held_for if body.on else None,
            name=body.name if body.on else None,
            changed_at=body.changed_at,
            by=who,
        )
        old = None if table.hold is None else _hold_mark(table.hold)
        if not hold_stands(old, _hold_mark(hold)):
            return False, None
        same = old is not None and hold_stands(_hold_mark(hold), old)
        return True, None if same else table.model_copy(update={"hold": hold})
    service = TableService(out_of_service=body.on, changed_at=body.changed_at, by=who)
    held = None if table.service is None else _service_mark(table.service)
    if not service_stands(held, _service_mark(service)):
        return False, None
    same = held is not None and service_stands(_service_mark(service), held)
    return True, None if same else table.model_copy(update={"service": service})
