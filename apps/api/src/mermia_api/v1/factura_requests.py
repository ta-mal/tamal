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
from tamal_pos_core.factura import FacturaAsk, FacturaRow, covers, fold_requests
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
_CHECK_BATCH = 50
"""TM-2325: how many checks the pending list reads and folds at a time (it reads more batches
until its page is full, so none is ever out of reach)."""
_MAX_BATCHES = 20
"""TM-2325: the most batches one pending page reads; past it the page is short and its
`next_cursor` reads on."""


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
    return _cursor_at(row.requested_at, str(row.id))


def _cursor_at(at: dt.datetime, key: str) -> str:
    raw = f"{at.isoformat()}|{key}".encode()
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
    """TM-2325: one row per check, paged by check in SQL. Each check with a pending request is
    placed by its earliest pending (`requested_at`, id), the cursor's key; a batch of checks
    after the cursor is read with every request of theirs (AS THE CALLER, so row-level security
    decides; all of a check's requests share its location) and folded: of each check, its oldest
    `_MAX_ALONG` pending and oldest `_MAX_ALONG` done requests, so a flood of one check costs a
    bounded read. A pending request a made factura of its check covers is left out in SQL
    (`_made_covers`), before the cap: it is not listed anyway, so a pile of such repeats never
    fills a check's read and keeps a real request out. The next batch is read while the page is
    not full, at most `_MAX_BATCHES`; a page cut there is short and its `next_cursor` is the last
    check read, so every check is reached and each call is bounded."""
    # TODO: #2336 close a repeat of a factura already made when it arrives, not filter it here.
    # TODO: #2336 read the batches and their rows in one snapshot (a row shown on two pages once).
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    found: list[tuple[FacturaRow, tuple[Any, ...]]] = []
    cursor_at, cursor_key = at, key
    batch = max(limit + 1, _CHECK_BATCH)
    more_checks = False
    for _ in range(_MAX_BATCHES):
        if len(found) > limit:
            break
        checks = s.conn.execute(
            """with firsts as (
                 select distinct on (p.tenant_id, p.location_id, p.order_id, p.check_id)
                   p.tenant_id, p.location_id, p.order_id, p.check_id, p.requested_at, p.id
                 from public.pos_factura_request p
                 where (%(loc)s::uuid is null or p.location_id = %(loc)s) and p.done_at is null
                   and not """
            + _made_covers("p")
            + """
                 order by p.tenant_id, p.location_id, p.order_id, p.check_id, p.requested_at, p.id)
               select tenant_id, location_id, order_id, check_id, requested_at, id from firsts
               where (requested_at, id) > (%(at)s, %(key)s)
               order by requested_at, id limit %(n)s""",
            {"loc": location_id, "at": cursor_at, "key": cursor_key, "n": batch},
        ).fetchall()
        if not checks:
            more_checks = False
            break
        rows = s.conn.execute(
            f"""select {_COLUMNS} from (
                  select q.*, row_number() over (
                      partition by q.tenant_id, q.location_id, q.order_id, q.check_id,
                        q.done_at is null
                      order by q.requested_at, q.id) as nth
                  from public.pos_factura_request q
                  join unnest(%(t)s::uuid[], %(l)s::uuid[], %(o)s::uuid[], %(c)s::uuid[])
                    as g(tenant_id, location_id, order_id, check_id)
                    on g.tenant_id = q.tenant_id and g.location_id = q.location_id
                    and g.order_id = q.order_id and g.check_id is not distinct from q.check_id
                  where q.done_at is not null or not {_made_covers("q")}
                ) f where f.nth <= %(most)s""",
            {
                "t": [c[0] for c in checks],
                "l": [c[1] for c in checks],
                "o": [c[2] for c in checks],
                "c": [c[3] for c in checks],
                "most": _MAX_ALONG,
            },
        ).fetchall()
        by_id = {r[0]: r for r in rows}
        folded = fold_requests(_ask_of(r) for r in rows)
        found.extend((row, by_id[row.lead.id]) for row in folded)
        found.extend((row, by_id[row.lead.id]) for row in _backstop(rows, folded))
        cursor_at, cursor_key = checks[-1][4], checks[-1][5]
        more_checks = len(checks) == batch
        if not more_checks:
            break
    found.sort(key=lambda pair: pair[0].first)
    if len(found) <= limit and more_checks:  # cut at `_MAX_BATCHES`: a short page, read on
        return Page[FacturaRequest](
            items=_with_fold(s, found), next_cursor=_cursor_at(cursor_at, str(cursor_key))
        )
    page_rows = found[: limit + 1]
    items = _with_fold(s, page_rows)
    if len(items) <= limit:
        return Page[FacturaRequest](items=items, next_cursor=None)
    last_at, last_id = page_rows[limit - 1][0].first
    return Page[FacturaRequest](items=items[:limit], next_cursor=_cursor_at(last_at, last_id))


def _backstop(rows: list[tuple[Any, ...]], folded: list[FacturaRow]) -> list[FacturaRow]:
    """A check whose pending read filled `_MAX_ALONG` and yet folds to nothing (copies of a
    made factura the SQL filter kept, being stricter than the fold) still gets a row: its oldest
    pending request read, saying the data differs. A "Hecha" on it closes up to `_MAX_ALONG`
    copies it covers, so a real request behind them is never kept out of Caja for good."""
    listed = {(r.lead.location_id, r.lead.order_id, r.lead.check_id) for r in folded}
    pending: dict[tuple[UUID, UUID, UUID | None], list[FacturaAsk]] = {}
    for r in rows:
        ask = _ask_of(r)
        if not ask.done:
            pending.setdefault((ask.location_id, ask.order_id, ask.check_id), []).append(ask)
    out: list[FacturaRow] = []
    for group, asks in pending.items():
        if group in listed or len(asks) < _MAX_ALONG:
            continue
        oldest = min(asks, key=lambda a: (a.requested_at, str(a.id)))
        key = (oldest.requested_at, str(oldest.id))
        out.append(FacturaRow(lead=oldest, repeats=(), data_differs=True, first=key))
    return out


def _plain_sql(column: str) -> str:
    """`tamal_pos_core.factura._plain` in SQL, over ASCII only (`COLLATE "C"`: `\\s` is ASCII
    white space and `lower()` ASCII letters, whatever the database's locale): blanks to one
    space, trimmed, lower case, empty as null. Python's rule folds more (Unicode spaces and case)
    on top of the same steps, so two values equal here are equal there: never looser."""
    return rf"""nullif(lower(btrim(regexp_replace(({column}) collate "C", '\s+', ' ', 'g'))), '')"""


def _made_covers(alias: str) -> str:
    """SQL: a request of its check already marked done covers the pending request `alias`
    (`tamal_pos_core.factura.covers`, done side first), so the fold would not list it. Only
    ever stricter than the fold (see `_plain_sql`): a request it keeps, the fold still weighs;
    copies it keeps that the fold hides are what `_backstop` is for."""
    optional = " and ".join(
        f"({_plain_sql(f'{alias}.{c}')} is null or {_plain_sql(f'{alias}.{c}')} = "
        f"{_plain_sql(f'd.{c}')})"
        for c in ("name", "postal_code", "tax_regime")
    )
    return f"""exists (
        select 1 from public.pos_factura_request d
        where d.tenant_id = {alias}.tenant_id and d.location_id = {alias}.location_id
          and d.order_id = {alias}.order_id and d.check_id is not distinct from {alias}.check_id
          and d.done_at is not null
          and upper(regexp_replace(d.rfc collate "C", '\\s', '', 'g'))
            = upper(regexp_replace({alias}.rfc collate "C", '\\s', '', 'g'))
          and {_plain_sql("d.email")} = {_plain_sql(f"{alias}.email")}
          and {optional})"""


def _with_fold(
    s: UserSession, rows: list[tuple[FacturaRow, tuple[Any, ...]]]
) -> list[FacturaRequest]:
    """Each folded row's lead as the API answers it, with its `repeat_ids` and `data_differs`."""
    loaded = {x.id: x for x in _backend_load(s, [r for _, r in rows])}
    return [
        loaded[row.lead.id].model_copy(
            update={"repeat_ids": [a.id for a in row.repeats], "data_differs": row.data_differs}
        )
        for row, _ in rows
    ]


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
    """TM-2325: Caja showed the row and the check's pending requests it `covers` as one row, so
    the call that marks the row also marks those (each with its own audit row, by the same
    database function and checks). One with other or more data stays pending: nobody saw it, it
    is the check's row now. Only when this call marked the row: a repeat of the call, or one for
    a row already done, marks nothing more. Oldest first, at most `_MAX_ALONG` (a flood of
    repeats is rate-limited per device; any left over the row covers, so they are not listed)."""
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
    along = [r[0] for r in others if covers(lead, _ask_of(r))]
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
