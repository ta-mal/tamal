"""#590: `POST /v1/pos/sessions` (docs/tamal/03-api-contract.md section 5.7, "A PIN session that
calls the back office"). A paired tablet trades the PIN session it wrote when a person typed their
PIN for a token of minutes (`StaffSession`) that goes where `userAuth` is asked (`pin_tokens`,
`session.open_session`).

What is checked, in one transaction as `service_role`, with the database's clock:

- **The device** is the token's (`pos_limits.SessionsDevice`: the unknown-token limit by address
  of #335, then a limit per tablet, `pos_limits.SESSIONS`). The session must name it. Inside the
  transaction the device is read again by its token, under the shared pairing lock (as
  `app.pos_push_begin`): an un-pairing waits for the token to be written, and then deletes it.
- **The proof**, as the push checks it (`tamal_pos_core.identity.session_is_proven`): the person's
  sealed pin key (only an active person with a POS role at the device's location has one here,
  `app.pos_push_context`) and this device's verifier key. Another device's session, an unknown or
  archived person, a proof that does not check, or a stored session with this id that differs or
  was flagged `identity_unverified`: `401 unauthenticated`.
- **The time.** A session's first token only within `FIRST_TOKEN_WITHIN` of `started_at` (either
  way: the device's clock); any token only until `started_at + pin_session_max`. Else `401
  session_expired`, and the app asks for the PIN. A session "had a token" when a row of it is in
  `pos_session_token`; rows are deleted only long after their session is over (`_FORGET_AFTER`),
  so a deleted row never turns an old session into a first one.

A session the server does not hold yet is stored as a push stores it (`app.pos_push_write_pin_
session`, its audit row included), unflagged since its proof checked, under the location's sync
lock so a push carrying the same session at the same moment never collides with it. The token is
kept only as its SHA-256, with `expires_at` = `TOKEN_LIFETIME` from now, never past the session's
end. The answer's `permissions` are the role's less `PIN_SESSION_EXCLUDED_PERMISSIONS` and the
back-office writes a PIN session does not make (`PIN_SESSION_HELD_WRITES`, #593). Like the shift
report, it never answers `426`.
"""

import base64
import datetime as dt
import logging
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends
from psycopg.types.json import Jsonb

from mermia_api import pin_token_cleanup
from mermia_api.server_secret import ServerSecrets, UnknownSecretVersion
from tamal_contracts import pin
from tamal_contracts.common import ErrorResponse
from tamal_contracts.identity import StaffSession
from tamal_contracts.permissions import Role, pin_session_permissions
from tamal_contracts.pos import PinSession, SyncFlag
from tamal_pos_core.identity import session_is_proven

from . import pin_tokens
from .errors import unauthenticated, unavailable
from .pos_device import (
    BACKEND_ROLE,
    PosConnection,
    PosDevice,
    PosSecrets,
    device_revoked,
    device_token,
    secret_version_missing,
    token_hash,
)
from .pos_limits import SessionsDevice

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]

FIRST_TOKEN_WITHIN = dt.timedelta(minutes=5)
"""A session's first token comes this close to the PIN (the mock's `PIN_FRESH`)."""
_FORGET_AFTER = pin_token_cleanup.FORGET_AFTER
"""A token row is deleted once it expired this long ago: its session is over by then. Here for
this device's rows; the hourly job (`pin_token_cleanup`) deletes those of every device."""
STATEMENT_TIMEOUT = "5s"
RETRY_AFTER = 2

router = APIRouter(
    prefix="/pos",
    tags=["POS sync"],
    responses={
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing changed: retry after `Retry-After`."},
    },
)


def _still_paired(conn: Conn, device_id: UUID, bearer: str) -> PosDevice:
    """The device again, inside this transaction, under the shared pairing lock that un-pairing
    and pairing take exclusively (as `app.pos_push_begin`): no un-pairing commits until this
    token is written, so it deletes it, and the verifier key is the current pairing's."""
    conn.execute(
        "select pg_advisory_xact_lock_shared(hashtextextended('tamal/pair-device/' || %s, 0))",
        (str(device_id),),
    )
    row = conn.execute(
        """select tenant_id, location_id, revoked_at, verifier_key_salt, verifier_key_version
           from public.pos_device where id = %s and token_hash = %s""",
        (device_id, token_hash(bearer)),
    ).fetchone()
    if row is None:  # paired again since the token was looked up: this one is gone
        raise unauthenticated()
    if row[2] is not None:
        raise device_revoked()
    return PosDevice(
        id=device_id,
        tenant_id=row[0],
        location_id=row[1],
        verifier_key_salt=bytes(row[3]),
        verifier_key_version=row[4],
    )


def _proof_key(
    secrets: ServerSecrets, device: PosDevice, staff_id: UUID, sealed: bytes
) -> bytes | None:
    pin_key = secrets.open_pin_key(device.tenant_id, staff_id, sealed)
    if pin_key is None:
        log.warning("pos: the sealed pin key of staff %s does not open", staff_id)
        return None
    verifier_key = secrets.verifier_key(
        device.id, device.verifier_key_salt, device.verifier_key_version
    )
    return pin.proof_key(verifier_key, pin_key)


def _person(conn: Conn, device: PosDevice, staff_id: UUID) -> tuple[Role, bytes] | None:
    """The person's POS role and sealed pin key, if they may enter on this device now. Their row
    is held (`for share`) until the token is written: a PIN being set again or cleared commits
    first and this reads the new one, or it waits for this token and its trigger deletes it
    (`app.pin_change_ends_tokens`, #593)."""
    conn.execute(
        "select 1 from public.staff where tenant_id = %s and id = %s for share",
        (device.tenant_id, staff_id),
    )
    try:
        rows = conn.execute(
            """select kind, value from app.pos_push_context(%s, '{}'::uuid[], null, null)
               where id = %s and kind in ('staff', 'pin')""",
            (device.id, staff_id),
        ).fetchall()
    except psycopg.errors.NoDataFound:  # un-paired since the token was looked up
        raise device_revoked() from None
    found = dict(rows)
    if "staff" not in found or "pin" not in found:
        return None
    try:
        role = Role(found["staff"])
    except ValueError:
        return None
    return role, base64.b64decode(found["pin"])  # Postgres breaks base64 into lines: not strict


def _stored_matches(conn: Conn, device: PosDevice, body: PinSession) -> bool | None:
    """None: the server does not hold this id. Else whether the stored one is this one and
    unflagged."""
    row = conn.execute(
        """select tenant_id, staff_id, device_id, started_at, proof, flags
           from public.pos_pin_session where id = %s""",
        (body.id,),
    ).fetchone()
    if row is None:
        return None
    return (row[0], row[1], row[2], row[3], row[4]) == (
        device.tenant_id,
        body.staff_id,
        body.device_id,
        body.started_at,
        body.proof,
    ) and SyncFlag.identity_unverified.value not in (row[5] or [])


def _store(conn: Conn, device: PosDevice, body: PinSession) -> None:
    """Store the session as a push would, under the location's sync lock, unless a push did."""
    conn.execute("select app.lock_sync(%s, %s)", (device.tenant_id, device.location_id))
    held = _stored_matches(conn, device, body)
    if held is None:
        doc = body.model_copy(update={"flags": []}).model_dump(mode="json")
        conn.execute("select app.pos_push_write_pin_session(%s, %s)", (device.id, Jsonb(doc)))
    elif not held:
        raise unauthenticated()


def _issue(conn: Conn, device: PosDevice, body: PinSession, token: str) -> dt.datetime:
    row = conn.execute(
        """insert into public.pos_session_token
             (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
           select %(t)s, %(loc)s, %(s)s, %(d)s, %(p)s, %(h)s, e.at
           from (select least(now() + %(life)s, %(started)s::timestamptz + %(max)s) as at) e
           where e.at > now()
           returning expires_at""",
        {
            "t": device.tenant_id,
            "loc": device.location_id,
            "s": body.id,
            "d": device.id,
            "p": body.staff_id,
            "h": pin_tokens.token_hash(token),
            "life": pin_tokens.TOKEN_LIFETIME,
            "started": body.started_at,
            "max": pin_tokens.SESSION_MAX,
        },
    ).fetchone()
    if row is None:
        raise pin_tokens.session_expired()
    conn.execute(
        """delete from public.pos_session_token
           where tenant_id = %s and device_id = %s and expires_at < now() - %s""",
        (device.tenant_id, device.id, _FORGET_AFTER),
    )
    expires_at: dt.datetime = row[0]
    return expires_at


@router.post(
    "/sessions",
    status_code=201,
    summary="Get a token for a PIN session",
    description="For the calls outside `/v1/pos/*` that a person who entered with a PIN may "
    "make (`GET /v1/me` says which). The body is the PIN session the device wrote when the "
    "PIN was typed; its proof is what is checked. Ask within minutes of the PIN; ask again "
    "with the same session when the token runs out. Needs the network: a PIN session works "
    "without it for everything the POS does.",
)
def start_pin_session(
    body: PinSession,
    secrets: PosSecrets,
    found: SessionsDevice,
    bearer: Annotated[str, Depends(device_token)],  # the one `found` was found by (cached)
    conn: PosConnection,
) -> StaffSession:
    if body.device_id != found.id:
        raise unauthenticated()
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            device = _still_paired(conn, found.id, bearer)
            person = _person(conn, device, body.staff_id)
            key = None if person is None else _proof_key(secrets, device, body.staff_id, person[1])
            if person is None or key is None or not session_is_proven(body, {body.staff_id: key}):
                raise unauthenticated()
            held = _stored_matches(conn, device, body)
            if held is False:
                raise unauthenticated()
            row = conn.execute(
                """select now(), exists (select 1 from public.pos_session_token
                                         where tenant_id = %s and pin_session_id = %s)""",
                (device.tenant_id, body.id),
            ).fetchone()
            assert row is not None
            age = row[0] - body.started_at
            if age > pin_tokens.SESSION_MAX:
                raise pin_tokens.session_expired()
            if not row[1] and abs(age) > FIRST_TOKEN_WITHIN:
                raise pin_tokens.session_expired(
                    "a PIN session gets its first token within minutes of the PIN"
                )
            if held is None:
                _store(conn, device, body)
            token = pin_tokens.new_token()
            expires_at = _issue(conn, device, body, token)
    except UnknownSecretVersion:  # its verifier key cannot be made: nothing was stored
        raise secret_version_missing(found) from None
    except (
        psycopg.errors.QueryCanceled,
        psycopg.errors.LockNotAvailable,
        psycopg.errors.DeadlockDetected,  # with a staff write on the same person: nothing kept
    ) as e:
        log.warning(
            "pos: PIN session %s could not finish (%s, timeout %s), answered 503",
            body.id,
            type(e).__name__,
            STATEMENT_TIMEOUT,
        )
        raise unavailable(RETRY_AFTER) from None
    return StaffSession(
        session_id=body.id,
        staff_id=body.staff_id,
        token=token,
        expires_at=expires_at,
        permissions=pin_session_permissions(person[0]),
    )
