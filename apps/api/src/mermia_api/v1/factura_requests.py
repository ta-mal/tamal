"""#1904 (proposed, "nota-factura"): a guest asks for a factura at the table.

- `PUT /v1/pos/factura-requests/{id}`: a tablet saves the request (the device's token; the tenant
  and the location are the device's). Added by id, first write wins: a new id is `applied`, one the
  server holds is `unchanged` and nothing is rewritten. The server never refuses a well-formed body:
  a bad RFC, email or postal code, or an order it does not know, is stored and flagged. Only
  lengths are refused (`422`). Never `426`.
- `GET /v1/factura-requests`: who holds `pos.reopen` (an owner, an admin or a manager, by account
  or PIN session) reads the requests of their locations, oldest first. The rows are read AS THE
  CALLER, so row-level security decides; the folio, table, total and names are then joined as the
  backend, for those rows alone.
- `POST /v1/pos/factura-requests/{id}/done`: a manager marks one done. A PIN session may not write
  outside `/v1/pos/*` (#593), so it is the device's route and the manager's PIN session rides in the
  body, checked as the cook's is for a sold-out mark (`pos_availability`). Safe to send twice.
- TM-2325 (proposed, "factura-unica"): the `pending` list shows one row per check (the earliest
  request, whose data wins; `repeat_ids`, `data_differs`), and done on the row marks the check's
  other pending requests done too (`tamal_pos_core.factura`).

The RFC, the email, the name, the postal code and the regime are personal data: never logged,
never echoed by an acknowledgement or an error, never in an audit value (the database writes the
audit row from ids alone).
"""

import base64
import binascii
import datetime as dt
import logging
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Query

from mermia_api.pos import push_store
from mermia_api.server_secret import UnknownSecretVersion
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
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
from tamal_contracts.permissions import Permission as P
from tamal_pos_core.availability import kitchen_mark_in_window
from tamal_pos_core.factura import FacturaAsk, fold_requests, same_data
from tamal_pos_core.identity import session_is_proven

from .core import perm
from .errors import ApiError, forbidden, not_found, unauthenticated, unavailable
from .pages import CursorParam, Limit
from .pos_availability import _BUSY as BUSY
from .pos_availability import (
    LOCK_TIMEOUT,
    RETRY_AFTER,
    STATEMENT_TIMEOUT,
)
from .pos_availability import _stored_session_holds as stored_session_holds
from .pos_device import (
    BACKEND_ROLE,
    PosConnection,
    PosSecrets,
    device_revoked,
    device_token,
    secret_version_missing,
    token_hash,
)
from .pos_limits import FacturaDevice, FacturaDoneDevice
from .session import Session, UserSession

log = logging.getLogger(__name__)

TAG = "POS sync"
device_router = APIRouter(prefix="/pos", tags=[TAG])
office_router = APIRouter(tags=[TAG])

_COLUMNS = """f.id, f.location_id, f.order_id, f.check_id, f.rfc, f.email, f.name, f.postal_code,
  f.tax_regime, f.requested_at, f.requested_by, f.flags, f.done_at, f.done_by"""
_MAX_ALONG = 200
"""TM-2325: the most repeats one "Hecha" marks with the row (a flood is rate-limited per device)."""
_MAX_FOLDED = 5000
"""TM-2325: the most requests one pending list reads to fold, oldest first (a bound on a flood;
a restaurant's pending facturas are a handful a day)."""


def _text(value: str | None) -> str | None:
    """What is stored: no NUL (the database refuses it), no lone surrogate, trimmed; blank: none."""
    if value is None:
        return None
    clean = value.encode("utf-8", "ignore").decode().replace("\x00", "").strip()
    return clean or None


def flags_of(rfc: str, email: str, postal_code: str | None) -> list[FacturaFlag]:
    """What is wrong with the text (never refused): the database adds `order_unknown`."""
    flags: list[FacturaFlag] = []
    if not rfc_ok(rfc):
        flags.append(FacturaFlag.rfc_invalid)
    if not email_ok(email):
        flags.append(FacturaFlag.email_invalid)
    if postal_code is not None and not postal_code_ok(postal_code):
        flags.append(FacturaFlag.postal_code_invalid)
    return flags


def _database_error(device_id: UUID, exc: psycopg.Error) -> ApiError:
    """An error the route did not foresee. Only the SQLSTATE is logged: the message of a database
    error can carry the row ("Failing row contains (...)"), and the row holds the RFC and email.
    It is answered as the contract's 500 (an `ApiError`, written as JSON with no traceback), so
    nothing of the original reaches a log through an unhandled-exception trace either."""
    log.error("factura: device %s: database error %s", device_id, exc.sqlstate)
    return ApiError(
        500,
        ErrorCode.internal,
        "The request could not be stored.",
        "No se pudo guardar. Intenta de nuevo.",
    )


def put_factura_request(
    id: UUID, body: FacturaRequestIn, device: FacturaDevice, conn: PosConnection
) -> FacturaRequestAck:
    """Stores the request once; the same id again is `unchanged`. A bad value is flagged."""
    rfc = (_text(body.rfc) or "-").upper()[:20]
    email = _text(body.email) or "-"
    name, postal, regime = _text(body.name), _text(body.postal_code), _text(body.tax_regime)
    flags = flags_of(rfc, email, postal)
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
            row = conn.execute(
                "select applied, flags from app.pos_add_factura_request"
                "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (
                    device.id,
                    id,
                    body.order_id,
                    body.check_id,
                    rfc,
                    email,
                    name,
                    postal,
                    regime,
                    [f.value for f in flags],
                    body.requested_at,
                    body.requested_by,
                ),
            ).fetchone()
    except psycopg.errors.NoDataFound:  # the device was un-paired since its token was read
        raise device_revoked() from None
    except psycopg.errors.UniqueViolation:
        # The id is held for another place. The server has it, so this is `unchanged` (a 404 would
        # be permanent and keep the tablet's queue stuck); nothing of that row is read or said.
        log.info("factura: device %s: id already held", device.id)
        return FacturaRequestAck(id=id, outcome="unchanged", flags=[])
    except BUSY as exc:
        log.warning("factura: device %s: %s, answered 503", device.id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    except psycopg.Error as exc:
        raise _database_error(device.id, exc) from None
    assert row is not None
    return FacturaRequestAck(
        id=id,
        outcome="applied" if row[0] else "unchanged",
        flags=[FacturaFlag(f) for f in row[1]],
    )


def _load(conn: Any, tenant_id: UUID, rows: list[tuple[Any, ...]]) -> list[FacturaRequest]:
    """The rows as a manager reads them: with the folio, table and total of the order and the
    names of the people. Run as the backend, for these rows' ids alone."""
    if not rows:
        return []
    orders = {
        r[0]: r
        for r in conn.execute(
            """select id, location_id, folio, table_label, total from public.pos_order
               where tenant_id = %s and id = any(%s)""",
            (tenant_id, [r[2] for r in rows]),
        ).fetchall()
    }
    checks = {
        r[0]: r
        for r in conn.execute(
            """select id, order_id, total from public.pos_check
               where tenant_id = %s and id = any(%s)""",
            (tenant_id, [r[3] for r in rows if r[3] is not None]),
        ).fetchall()
    }
    people = {
        r[0]: r[1]
        for r in conn.execute(
            """select id, display_name from public.staff where tenant_id = %s and id = any(%s)""",
            (tenant_id, [x for r in rows for x in (r[10], r[13]) if x is not None]),
        ).fetchall()
    }
    out: list[FacturaRequest] = []
    for r in rows:
        order = orders.get(r[2])
        if order is not None and order[1] != r[1]:
            order = None  # another location's order is not this request's
        check = checks.get(r[3]) if r[3] is not None else None
        if check is not None and (order is None or check[1] != r[2]):
            check = None
        flags = [FacturaFlag(f) for f in r[11] if not (f == "order_unknown" and order is not None)]
        out.append(
            FacturaRequest(
                id=r[0],
                location_id=r[1],
                order_id=r[2],
                check_id=r[3],
                folio=order[2] if order else None,
                table_label=order[3] if order else None,
                # a `check_id` that matches no check of this order shows no total, never the order's
                total=(
                    None
                    if order is None
                    else (order[4] if r[3] is None else (check[2] if check else None))
                ),
                rfc=r[4],
                email=r[5],
                name=r[6],
                postal_code=r[7],
                tax_regime=r[8],
                requested_at=r[9],
                requested_by=r[10],
                requested_by_name=people.get(r[10]),
                flags=flags,
                status=FacturaStatus.pending if r[12] is None else FacturaStatus.done,
                done_at=r[12],
                done_by_name=people.get(r[13]),
            )
        )
    return out


def _bad_cursor() -> ApiError:
    return ApiError(
        422,
        ErrorCode.validation_error,
        "The cursor is not one this API wrote.",
        "Revisa los datos e intenta de nuevo.",
        [ErrorDetail(field="cursor", message="unknown cursor")],
    )


def _after(cursor: str | None) -> tuple[dt.datetime, UUID]:
    if cursor is None:
        return dt.datetime.min.replace(tzinfo=dt.UTC), UUID(int=0)
    try:
        text = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        at, _, key = text.partition("|")
        when = dt.datetime.fromisoformat(at)
        if when.tzinfo is None:  # TM-2325: the pending page compares it in Python
            raise ValueError("cursor time without a zone")
        return when, UUID(key)
    except (binascii.Error, ValueError):
        raise _bad_cursor() from None


def _cursor(row: FacturaRequest) -> str:
    raw = f"{row.requested_at.isoformat()}|{row.id}".encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def list_factura_requests(
    s: UserSession,
    limit: Limit = 50,
    cursor: CursorParam = None,
    location_id: Annotated[UUID | None, Query()] = None,
    status: Annotated[FacturaStatus, Query()] = FacturaStatus.pending,
) -> Page[FacturaRequest]:
    """Oldest `requested_at` first, in pages. Anyone without `pos.reopen` is `403`. `pending`
    shows one row per check (TM-2325, `tamal_pos_core.factura.fold_requests`)."""
    s.require(P.pos_reopen)
    at, key = _after(cursor)
    if status is FacturaStatus.pending:
        return _pending_page(s, location_id, at, key, limit)
    rows = s.conn.execute(
        f"""select {_COLUMNS} from public.pos_factura_request f
            where (%(loc)s::uuid is null or f.location_id = %(loc)s)
              and f.done_at is not null
              and (f.requested_at, f.id) > (%(at)s, %(key)s)
            order by f.requested_at, f.id limit %(limit)s""",
        {"loc": location_id, "at": at, "key": key, "limit": limit + 1},
    ).fetchall()
    items = _backend_load(s, rows)
    more = len(items) > limit
    items = items[:limit]
    return Page[FacturaRequest](items=items, next_cursor=_cursor(items[-1]) if more else None)


def _ask_of(r: tuple[Any, ...]) -> FacturaAsk:
    """A row of `_COLUMNS` as the fold reads it."""
    return FacturaAsk(
        id=r[0],
        location_id=r[1],
        order_id=r[2],
        check_id=r[3],
        requested_at=r[9],
        rfc=r[4],
        email=r[5],
        name=r[6],
        postal_code=r[7],
        tax_regime=r[8],
        done=r[12] is not None,
    )


def _pending_page(
    s: UserSession, location_id: UUID | None, at: dt.datetime, key: UUID, limit: int
) -> Page[FacturaRequest]:
    """TM-2325: every request of each check that has one pending (read AS THE CALLER, so
    row-level security decides; all of a check's requests share its location), folded into one
    row per check, then paged by the row's request. Pending requests are few (a manager clears
    them in Caja), so the set is read and folded here, oldest first up to `_MAX_FOLDED`."""
    # TODO: #2336 close (or leave out in SQL) a repeat of a factura already made, not read it here.
    rows = s.conn.execute(
        f"""with open as (
              select distinct p.tenant_id, p.location_id, p.order_id, p.check_id
              from public.pos_factura_request p
              where (%(loc)s::uuid is null or p.location_id = %(loc)s) and p.done_at is null)
            select {_COLUMNS} from public.pos_factura_request f
            join open o on o.tenant_id = f.tenant_id and o.order_id = f.order_id
              and o.location_id = f.location_id and o.check_id is not distinct from f.check_id
            order by f.requested_at, f.id limit %(most)s""",
        {"loc": location_id, "most": _MAX_FOLDED},
    ).fetchall()
    by_id = {r[0]: r for r in rows}
    after = (at, str(key))
    folded = [
        row
        for row in fold_requests(_ask_of(r) for r in rows)
        if (row.lead.requested_at, str(row.lead.id)) > after
    ][: limit + 1]
    loaded = {x.id: x for x in _backend_load(s, [by_id[row.lead.id] for row in folded])}
    items = [
        loaded[row.lead.id].model_copy(
            update={"repeat_ids": [a.id for a in row.repeats], "data_differs": row.data_differs}
        )
        for row in folded
    ]
    more = len(items) > limit
    items = items[:limit]
    return Page[FacturaRequest](items=items, next_cursor=_cursor(items[-1]) if more else None)


def _backend_load(s: Session, rows: list[tuple[Any, ...]]) -> list[FacturaRequest]:
    s.conn.execute(f"set local role {BACKEND_ROLE}")
    try:
        return _load(s.conn, s.caller.tenant_id, rows)
    finally:
        s.conn.execute("set local role authenticated")


def mark_factura_request_done(
    id: UUID,
    body: FacturaDoneIn,
    secrets: PosSecrets,
    device: FacturaDoneDevice,
    token: Annotated[str, Depends(device_token)],
    conn: PosConnection,
) -> FacturaRequest:
    """The person of `pin_session` needs a session of this device that checks (as a cook's does
    for a sold-out mark) and `pos.reopen` at the device's location. Idempotent."""
    received_at = dt.datetime.now(dt.UTC)
    session = body.pin_session
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
            known = push_store.identify(conn, device.id, token_hash(token))
            keys = secrets.proof_keys(known, push_store.sealed_pin_keys(conn, device.id))
            if (
                session.device_id != device.id
                or not session_is_proven(session, keys)
                or not kitchen_mark_in_window(session.started_at, received_at, received_at)
                or not stored_session_holds(conn, known.tenant_id, session)
            ):
                raise forbidden()
            marked = conn.execute(
                "select app.set_factura_request_done(%s, %s, %s)",
                (device.id, id, session.staff_id),
            ).fetchone()
            along = (
                _mark_check_done(conn, known.tenant_id, device.id, id, session.staff_id)
                if (marked is not None and marked[0])
                else []
            )
            rows = conn.execute(
                f"""select {_COLUMNS} from public.pos_factura_request f
                    where f.tenant_id = %s and f.id = %s""",
                (known.tenant_id, id),
            ).fetchall()
            out = _load(conn, known.tenant_id, rows)
    except push_store.UnknownDevice:
        raise unauthenticated() from None
    except push_store.DeviceRevoked:
        raise device_revoked() from None
    except UnknownSecretVersion:
        raise secret_version_missing(device) from None
    except psycopg.errors.InsufficientPrivilege:  # a person who may not reopen here
        raise forbidden() from None
    except psycopg.errors.NoDataFound:  # no such request here
        raise not_found("factura request") from None
    except BUSY as exc:
        log.warning("factura: device %s: %s, answered 503", device.id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    except psycopg.Error as exc:
        raise _database_error(device.id, exc) from None
    return out[0].model_copy(update={"repeat_ids": along})


def _mark_check_done(
    conn: Any, tenant_id: UUID, device_id: UUID, id: UUID, staff_id: UUID
) -> list[UUID]:
    """TM-2325: Caja showed a check's pending requests with the same data as one row, so the
    call that marks the row also marks those (each with its own audit row, by the same database
    function and checks). One with other data stays pending: nobody saw it, it is the check's
    row now. Only when this call marked the row: a repeat of the call, or one for a row already
    done, marks nothing more. Oldest first, at most `_MAX_ALONG` (a flood of repeats is
    rate-limited per device; any left over match a done one, so they are not listed)."""
    # TODO: #2336 lock the check's rows oldest first, so two managers' "Hecha" never deadlock.
    [marked] = conn.execute(
        f"select {_COLUMNS} from public.pos_factura_request f where f.tenant_id = %s and f.id = %s",
        (tenant_id, id),
    ).fetchall()
    lead = _ask_of(marked)
    others = conn.execute(
        f"""select {_COLUMNS} from public.pos_factura_request f
            where f.tenant_id = %(tenant)s and f.location_id = %(loc)s
              and f.order_id = %(order)s and f.check_id is not distinct from %(check)s
              and f.id <> %(id)s and f.done_at is null
            order by f.requested_at, f.id limit %(most)s""",
        {
            "tenant": tenant_id,
            "loc": lead.location_id,
            "order": lead.order_id,
            "check": lead.check_id,
            "id": id,
            "most": _MAX_ALONG,
        },
    ).fetchall()
    along = [r[0] for r in others if same_data(lead, _ask_of(r))]
    for other in along:
        conn.execute(
            "select app.set_factura_request_done(%s, %s, %s)", (device_id, other, staff_id)
        )
    return along


device_router.add_api_route(
    "/factura-requests/{id}",
    put_factura_request,
    methods=["PUT"],
    operation_id="put_factura_request",
    summary="A tablet saves a guest's request for a factura",
    responses={
        422: {"model": ErrorResponse, "description": "`validation_error`: a length is over."},
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
)
office_router.add_api_route(
    "/factura-requests",
    list_factura_requests,
    methods=["GET"],
    operation_id="list_factura_requests",
    summary="The factura requests of a location, oldest first",
    **perm(P.pos_reopen),
)
device_router.add_api_route(
    "/factura-requests/{id}/done",
    mark_factura_request_done,
    methods=["POST"],
    operation_id="mark_factura_request_done",
    summary="A manager marks a factura request done, with their PIN session",
    responses={
        403: {"model": ErrorResponse, "description": "`forbidden`: the session does not check."},
        404: {"model": ErrorResponse, "description": "`not_found`: no such request here."},
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
    **perm(P.pos_reopen),
)
