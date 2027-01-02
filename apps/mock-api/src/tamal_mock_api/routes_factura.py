"""#1904 (proposed, "nota-factura"): a guest asks for a factura at the table.

The tablet saves the request offline and sends it (`PUT /v1/pos/factura-requests/{id}`, a device);
a manager (`pos.reopen`) reads the pending ones in Caja and marks each done. The server never
refuses a well-formed body: a bad RFC, email or postal code, or an order it does not know yet, is
stored and flagged. The RFC and the email are personal data: never in an answer to the device,
never in an error (the 422 handler drops `input`), never logged.
"""

import datetime as dt
from dataclasses import dataclass, replace
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from tamal_contracts.common import ErrorResponse, Page
from tamal_contracts.factura import (
    FacturaDoneIn,
    FacturaFlag,
    FacturaRequest,
    FacturaRequestAck,
    FacturaRequestIn,
    FacturaStatus,
    email_ok,
    postal_code_ok,
    rfc_ok,
)
from tamal_contracts.identity import Me
from tamal_contracts.permissions import Permission as P
from tamal_contracts.pos import PinSession, SyncFlag
from tamal_mock_api.devices import DEVICES, Caller, proof_keys
from tamal_mock_api.kit import (
    CursorParam,
    DeviceAuth,
    Limit,
    UserAuth,
    device_bearer,
    forbidden,
    not_found,
    page,
    perm,
    user_bearer,
)
from tamal_mock_api.routes_core import me_of
from tamal_mock_api.state import STATE
from tamal_pos_core.availability import kitchen_mark_in_window
from tamal_pos_core.factura import FacturaAsk, covers, fold_requests
from tamal_pos_core.identity import session_is_proven

device = APIRouter(prefix="/v1/pos", tags=["POS sync"], dependencies=[Depends(device_bearer)])
office = APIRouter(prefix="/v1", tags=["POS sync"], dependencies=[Depends(user_bearer)])


@dataclass(frozen=True, slots=True)
class _Stored:
    """What the mock keeps per request id: the first write (its folio, table, total and
    `order_unknown` are looked up when it is READ, as the real API does: a request that arrived
    before its order shows the table once the order is there), plus who and when it was marked.
    `acked` are the flags the device was told at the write."""

    row: FacturaRequest
    acked: list[FacturaFlag]


# By request id. The mock never resets and an id is the device's own, so one id is one request.
_REQUESTS: dict[UUID, _Stored] = {}


def _caller(auth: DeviceAuth) -> Caller:
    return DEVICES.caller(auth.credentials if auth else None)


def _order_of(row: FacturaRequest) -> Any:
    """The order of this request at its own location, or none (another place's is not it)."""
    found = STATE.orders.get(row.order_id)
    order = found[1] if found else None
    return order if order is not None and order.location_id == row.location_id else None


def _view(row: FacturaRequest, scope: str | None) -> FacturaRequest:
    """The request as a manager reads it now: the order's folio, table and total (a `check_id`
    that matches no check of the order shows no total), `order_unknown` only while the order is
    not here, and the name of whoever asked."""
    order = _order_of(row)
    flags: list[FacturaFlag] = [f for f in row.flags if f is not FacturaFlag.order_unknown]
    total = None
    if order is not None:
        check = next((c for c in order.checks if c.id == row.check_id), None)
        if row.check_id is None:
            total = order.totals.total
        elif check is not None:
            total = check.totals.total
    else:
        flags.append(FacturaFlag.order_unknown)
    named = STATE.roster.people(scope).get(row.requested_by) if row.requested_by else None
    return row.model_copy(
        update={
            "folio": order.folio if order else None,
            "table_label": order.table_label if order else None,
            "total": total,
            "flags": flags,
            "requested_by_name": named[0] if named else None,
        }
    )


def _flags(body: FacturaRequestIn, known: bool) -> list[FacturaFlag]:
    flags: list[FacturaFlag] = []
    if not rfc_ok(body.rfc.strip().upper()):
        flags.append(FacturaFlag.rfc_invalid)
    if not email_ok(body.email.strip()):
        flags.append(FacturaFlag.email_invalid)
    if body.postal_code is not None and not postal_code_ok(body.postal_code.strip()):
        flags.append(FacturaFlag.postal_code_invalid)
    if not known:
        flags.append(FacturaFlag.order_unknown)
    return flags


@device.put(
    "/factura-requests/{id}",
    summary="A tablet saves a guest's request for a factura",
    description='Since #1904 (proposed, "nota-factura"): added by id, first write '
    "wins: a new id is stored (`applied`), one the server already has is `unchanged` and nothing "
    "is rewritten. Only lengths are refused (`422`); a bad RFC, email or postal code, or an "
    "order the server does not know yet, is stored and flagged. Never answers `426`. The answer "
    "never echoes the personal data.",
)
def put_factura_request(
    id: UUID, body: FacturaRequestIn, caller: Annotated[Caller, Depends(_caller)]
) -> FacturaRequestAck:
    held = _REQUESTS.get(id)
    if held is not None:
        # an id held for another location: the server has it, and says nothing of that row
        mine = held.row.location_id == caller.device.location_id
        return FacturaRequestAck(id=id, outcome="unchanged", flags=held.acked if mine else [])
    found = STATE.orders.get(body.order_id)
    known = found is not None and found[1].location_id == caller.device.location_id
    acked = _flags(body, known)
    row = FacturaRequest(
        id=id,
        location_id=caller.device.location_id,
        order_id=body.order_id,
        check_id=body.check_id,
        folio=None,
        table_label=None,
        total=None,
        rfc=body.rfc,
        email=body.email,
        name=body.name,
        postal_code=body.postal_code,
        tax_regime=body.tax_regime,
        requested_at=body.requested_at,
        requested_by=body.requested_by,
        requested_by_name=None,
        flags=acked,
        status=FacturaStatus.pending,
        done_at=None,
        done_by_name=None,
    )
    _REQUESTS[id] = _Stored(row, acked)
    return FacturaRequestAck(id=id, outcome="applied", flags=acked)


def _may_read(auth: UserAuth) -> Me:
    """Who is asking, if they hold `pos.reopen` (an owner, an admin or a manager, by account or
    PIN session); anyone else is `403`."""
    me = me_of(auth.credentials if auth else "")
    if P.pos_reopen not in me.permissions:
        raise forbidden()
    return me


@office.get(
    "/factura-requests",
    summary="The factura requests of a location, oldest first",
    description='Since #1904 (proposed, "nota-factura"): for someone who may reopen '
    "(`pos.reopen`: an owner, an admin or a manager, by account or PIN session); anyone else "
    "is `403` and reads nothing. `status` defaults to `pending`. Since TM-2325 (proposed, "
    '"factura-unica"): `pending` shows one row per check (same order and `check_id`), the '
    "earliest request, whose data wins; the check's other pending requests it covers (the same "
    "RFC and email, nothing it lacks or has otherwise) ride along in `repeat_ids`, and "
    "`data_differs` says one of the check's requests gave other or more data (that one is the "
    "check's row once this one is done). A request one of its check already done covers is not "
    "pending. Rows come by the check's earliest pending request. `done` shows each request "
    "marked done, as stored.",
    **perm(P.pos_reopen),
)
def list_factura_requests(
    auth: UserAuth,
    request: Request,
    limit: Limit = 50,
    cursor: CursorParam = None,
    location_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[FacturaStatus, Query()] = FacturaStatus.pending,
) -> Page[FacturaRequest]:
    me = _may_read(auth)
    scope = request.headers.get("x-mock-scope")
    mine = None if me.all_locations else {loc.id for loc in me.locations}
    seen = [
        s.row
        for s in _REQUESTS.values()
        if (location_id is None or s.row.location_id == location_id)
        and (mine is None or s.row.location_id in mine)
    ]
    if status is FacturaStatus.done:  # each request marked done, as stored
        rows = [_view(r, scope) for r in seen if r.status is FacturaStatus.done]
        rows.sort(key=lambda r: (r.requested_at, str(r.id)))
        return page(rows, limit, cursor)
    # TM-2325: one row per check, the earliest request; the others ride along
    rows = [
        _view(_REQUESTS[row.lead.id].row, scope).model_copy(
            update={"repeat_ids": [a.id for a in row.repeats], "data_differs": row.data_differs}
        )
        for row in fold_requests(_ask_of(r) for r in seen)
    ]
    return page(rows, limit, cursor)


def _ask_of(row: FacturaRequest) -> FacturaAsk:
    return FacturaAsk(
        id=row.id,
        location_id=row.location_id,
        order_id=row.order_id,
        check_id=row.check_id,
        requested_at=row.requested_at,
        rfc=row.rfc,
        email=row.email,
        name=row.name,
        postal_code=row.postal_code,
        tax_regime=row.tax_regime,
        done=row.status is FacturaStatus.done,
    )


def _who_marks(session: PinSession, caller: Caller, request: Request) -> str:
    """The name of the person whose PIN session stands behind the mark, as the real API checks
    it (the cook's session of a sold-out mark): it names this device, its proof checks with the
    device's keys, the server holds no different or flagged session with its id, the server's
    clock is inside its window, and the person holds `pos.reopen` here; else `403`."""
    scope = request.headers.get("x-mock-scope")
    if session.device_id != caller.device.id:
        raise forbidden()
    keys = proof_keys(caller.verifier_key, scope) if caller.paired else None
    if keys is not None and not session_is_proven(session, keys):
        raise forbidden()
    stored = STATE.pin_sessions.get(session.id)
    if stored is not None and (
        (stored.staff_id, stored.device_id, stored.started_at)
        != (session.staff_id, session.device_id, session.started_at)
        or SyncFlag.identity_unverified in stored.flags
    ):
        raise forbidden()
    now = dt.datetime.now(dt.UTC)
    if not kitchen_mark_in_window(session.started_at, now, now):
        raise forbidden()
    may = STATE.roster.permissions(scope).get(session.staff_id)
    if may is None or P.pos_reopen not in may:
        raise forbidden()
    works_here = any(
        r.id == session.staff_id and r.is_active and caller.device.location_id in r.location_ids
        for r in STATE.roster.rows(scope)
    )
    if not works_here:  # the database also asks that the person works at the device's location
        raise forbidden()
    return STATE.roster.people(scope)[session.staff_id][0]


@device.post(
    "/factura-requests/{id}/done",
    summary="A manager marks a factura request done, with their PIN session",
    description='Since #1904 (proposed, "nota-factura"): the factura was made outside '
    "Tamal. The PIN session of a person who holds `pos.reopen` (an owner, an admin or a "
    "manager), typed on this device, rides in the body: a PIN session may not write outside "
    "`/v1/pos/*`. The session must check as the cook's does for a sold-out mark; else `403`. "
    "Safe to send twice: one already done is answered as it stands. Another location's or an "
    "unknown request is `404`. Since TM-2325: the call that marks it also marks every other "
    "pending request of the same check it covers (one row in Caja) and names them in "
    "`repeat_ids`; a request of the check with other or more data stays pending.",
    responses={
        403: {"model": ErrorResponse, "description": "`forbidden`: the session does not check."},
        404: {"model": ErrorResponse, "description": "`not_found`: no such request here."},
    },
    **perm(P.pos_reopen),
)
def mark_factura_request_done(
    id: UUID,
    body: FacturaDoneIn,
    caller: Annotated[Caller, Depends(_caller)],
    request: Request,
) -> FacturaRequest:
    who = _who_marks(body.pin_session, caller, request)
    held = _REQUESTS.get(id)
    if held is None or held.row.location_id != caller.device.location_id:
        raise not_found("factura request")
    scope = request.headers.get("x-mock-scope")
    if held.row.status is FacturaStatus.done:
        return _view(held.row, scope)
    now = dt.datetime.now(dt.UTC)
    mark = {"status": FacturaStatus.done, "done_at": now, "done_by_name": who}
    row = held.row.model_copy(update=mark)
    _REQUESTS[id] = replace(held, row=row)
    # TM-2325: every other pending request of the same check that this one covers is done with
    # it (Caja showed them as one row); only when this call marked it, never on a repeat of the
    # call. One with other or more data stays pending: nobody saw it, it is the check's row now.
    marked = _ask_of(row)
    along: list[UUID] = []
    for other_id, other in list(_REQUESTS.items()):
        o = other.row
        if (
            o.status is FacturaStatus.pending
            and (o.location_id, o.order_id, o.check_id)
            == (row.location_id, row.order_id, row.check_id)
            and covers(marked, _ask_of(o))
        ):
            _REQUESTS[other_id] = replace(other, row=o.model_copy(update=mark))
            along.append(other_id)
    along.sort(key=lambda i: (_REQUESTS[i].row.requested_at, str(i)))
    return _view(row, scope).model_copy(update={"repeat_ids": along})
