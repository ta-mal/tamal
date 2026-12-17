"""Who is calling `/v1/pos/*`: the paired device its token names (docs/tamal/03-api-contract.md
section 2, Authentication, and section 5.8).

A device token is 32 random bytes that never expire; the database keeps only its SHA-256
(`pos_device.token_hash`), so the device is found by the hash. The device's row then says the
tenant and the location: nothing in a query or a body decides them. An un-paired device
(`revoked_at` set) answers `401 device_revoked`, which no other situation answers; a token the
server does not know answers `401 unauthenticated`.

The POS SQL runs as `service_role` (the device has no account and no claims), so this lookup is
the only thing that keeps a device to its own tenant and location. The connection is
`service_role` from the moment it opens, so a helper that forgets `set local role` still never
runs as the login (a superuser locally).

Before any database work (security review F1, F2):

- **The token's shape.** The server issues `tamal_device_` + 43 base64url characters (32 random
  bytes, `new_device_token`). Anything else is `401 unauthenticated` with no connection opened;
  the push checks it before reading its body.
- **A cap on connections.** The POS routes hold at most `TAMAL_POS_DB_CONNECTIONS` (default 10)
  connections at once in this process; past it `503` with `Retry-After`, nothing opened.
- **Unknown tokens, by address** (#335, `pos_strangers`). An address that sent too many tokens
  the server does not know (or un-paired ones) gets `429` with `Retry-After` for any token this
  process does not know, before a connection; a paired tablet is not held back (see there for
  its one short wait). Whatever the address, such tokens share a few of the connections
  (#583, `stranger_slot`), so a flood from many addresses leaves the rest to known tablets.
"""

import datetime as dt
import hashlib
import logging
import re
import secrets
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from functools import cache
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.security.utils import get_authorization_scheme_param

from mermia_api.server_secret import ServerSecrets, UnknownSecretVersion, server_secrets
from tamal_contracts.common import ErrorCode
from tamal_contracts.identity import PAIRING_CODE_PREFIX, PAIRING_TYPED_ALPHABET, TYPED_CODE_PATTERN

from . import pos_config, pos_strangers
from .caller_address import caller_address
from .errors import ApiError, unauthenticated, unavailable
from .session import db_url

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]

BACKEND_ROLE = "service_role"
TOKEN_PREFIX = "tamal_device_"
_TOKEN = re.compile(rf"{TOKEN_PREFIX}[A-Za-z0-9_-]{{43}}")
RETRY_AFTER = 2
"""Seconds a device waits when every POS connection is in use: requests end in about that."""
CONNECT_TIMEOUT = 5

device_bearer = HTTPBearer(
    scheme_name="deviceAuth",
    auto_error=False,
    description="The token a POS device got when it was paired. It does not expire; "
    "un-pairing the device ends it.",
)


def device_revoked() -> ApiError:
    return ApiError(  # the mock's words (`tamal_mock_api.devices`)
        401,
        ErrorCode.device_revoked,
        "this device was un-paired",
        "Este dispositivo fue desvinculado. Hay que vincularlo de nuevo.",
    )


def _not_configured() -> ApiError:
    return ApiError(
        500,
        ErrorCode.internal,
        "The server is not configured for POS devices.",
        "El servidor no está listo para los dispositivos. Intenta más tarde.",
    )


def secret_version_missing(device: "PosDevice") -> ApiError:
    """A device paired under a secret version the server no longer holds (a botched rotation):
    the contract's 500, logged with what support needs and no secret."""
    log.error(
        "pos: device %s was paired under server secret v%d, which this server does not hold",
        device.id,
        device.verifier_key_version,
    )
    return _not_configured()


def new_device_token() -> str:
    """A device token as pairing issues it: the prefix and 32 random bytes in base64url. Not
    known to this process until its pairing is stored (`paired`): a refused pairing adds
    nothing (#594). A token whose pairing failed is never sent, so nobody can use it."""
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


def paired(token: str, device_id: UUID) -> None:
    """Keeps a token whose pairing was stored as known (#335): a tablet paired through this
    process is never held back by the limit on unknown tokens. Only the device's newest: a
    repeat of its pairing replaced the earlier token in the database (#599)."""
    pos_strangers.mint(token_hash(token), str(device_id))


def new_pairing_token() -> str:
    """A pairing token (contract 5.8): the same shape rule as a device token, another prefix."""
    return PAIRING_CODE_PREFIX + secrets.token_urlsafe(32)


# TODO: #843 count wrong typed codes per IPv6 /48 too, and show the manager who paired.
def new_typed_code() -> str:
    """A pairing code to type (contract 5.8, #319): 8 symbols of the 32-symbol alphabet, 40
    bits, in two groups of four. Stored as a keyed hash (`code_hash`); it lives 5 minutes and
    the limit on wrong codes bounds guessing."""
    pick = [secrets.choice(PAIRING_TYPED_ALPHABET) for _ in range(8)]
    return "".join(pick[:4]) + "-" + "".join(pick[4:])


def code_hash(code: str, secrets: ServerSecrets | None) -> str:
    """What `device_pairing_code.code_hash` keeps of a pairing code. A token (256 bits) is a
    plain SHA-256; a typed code (40 bits) is a keyed hash, so a copy of the table cannot give
    back a live code (#319). The shape decides: the two never overlap."""
    if re.fullmatch(TYPED_CODE_PATTERN, code) is not None:
        if secrets is None:
            raise RuntimeError("a typed pairing code is hashed with the server secret")
        try:
            return secrets.typed_code_hash(code)
        except UnknownSecretVersion:  # v1 must stay in the secret store (pin lookups need it too)
            log.exception("pos: server secret v1 is missing: a typed pairing code cannot be kept")
            raise _not_configured() from None
    return token_hash(code)


def well_formed(token: str) -> bool:
    return _TOKEN.fullmatch(token) is not None


def well_formed_header(authorization: str | None) -> bool:
    """An `Authorization: Bearer <token>` header whose token has the issued shape."""
    scheme, token = get_authorization_scheme_param(authorization)
    return scheme.lower() == "bearer" and well_formed(token)


@dataclass(frozen=True, slots=True)
class PosDevice:
    """A paired device, as its row says."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    verifier_key_salt: bytes
    verifier_key_version: int
    token_hash: str = ""
    """The hash of the token the device was found by (empty: not known, nothing is written for it
    by `note_outbox`)."""


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


_TRANSIENT_SQLSTATES = frozenset({"53300", "57P01", "57P02", "57P03"})
"""Too many connections, and the server shutting down, crashing or starting up."""
_TRANSIENT_WORDS = (
    "connection refused",
    "timeout expired",
    "timed out",
    "too many clients",
    "remaining connection slots",
    "is shutting down",
    "is starting up",
    "terminating connection",
    # TM-309: crash recovery and a standby or a restart that does not take connections yet
    "is in recovery mode",
    "not yet accepting connections",
    "is not accepting connections",
    # libpq: the server or a proxy dropped the connection while it opened, or mid-request
    "server closed the connection unexpectedly",
    # psycopg: a statement on a connection already dropped mid-request (#593)
    "the connection is lost",
    # Supavisor full (supabase/supavisor lib/supavisor/errors/max_connections_error.ex):
    # "max clients reached in session mode ...", "max client connections reached, limit: N"
    # TODO: #309 confirm the wording a full pooler gives on staging.
    "max clients reached",
    "max client connections reached",
)
_QUOTED = re.compile(r'"[^"]*"')
_ADDRESS = re.compile(r"\([0-9A-Fa-f:.%]+\)")


def transient(error: psycopg.OperationalError) -> bool:
    """A failure to connect that goes away by itself: the database refuses, is slow, is full or
    is restarting. psycopg raises a plain `OperationalError` for every libpq connect failure and
    sets no SQLSTATE on it, so the words of libpq's message decide; an unknown message is not
    transient (a loud 500 beats a quiet 503 that never ends). Authentication (`28P01`,
    `28000`), an unknown database (`3D000`) and a bad URL are never transient."""
    if error.sqlstate is not None:
        return error.sqlstate in _TRANSIENT_SQLSTATES
    text = str(error).lower()
    return any(word in text for word in _TRANSIENT_WORDS)


def _cause(error: Exception) -> str:
    """What a failed connect logs: libpq's message for an `OperationalError`, so on-call can tell
    a wrong password from a full pooler, with every quoted name (host, user, database, socket)
    and the host's address taken out. libpq never puts the password in it. Any other error (a
    URL that does not parse, a missing setting) logs its class only: its message can quote the
    URL."""
    if not isinstance(error, psycopg.OperationalError):
        return type(error).__name__
    text = _ADDRESS.sub("(?)", _QUOTED.sub('"?"', str(error)))
    sqlstate = f" [{error.sqlstate}]" if error.sqlstate else ""
    return f"{type(error).__name__}{sqlstate}: {' '.join(text.split())}"


@cache
def connection_slots() -> threading.BoundedSemaphore:
    return threading.BoundedSemaphore(pos_config.max_connections())


@contextmanager
def connection_slot() -> Iterator[None]:
    """One of the process's POS connections, or `503` at once when all are in use: a device
    retries, and a flood of requests cannot take every connection of the database."""
    slots = connection_slots()
    if not slots.acquire(blocking=False):
        log.warning("pos: every POS database connection is in use, answered 503")
        raise unavailable(RETRY_AFTER)
    try:
        yield
    finally:
        slots.release()


def pos_connection() -> Iterator[Conn]:
    """A connection with no transaction open, as `service_role` from the start: the POS layers
    open their own transactions (`sync_read` its two, `push_apply` one) and still `set local
    role` in each. Closed after the answer."""
    # TODO: #151 take the connection from the service's psycopg_pool (max size = this cap, a
    # short acquire timeout answering 503) instead of one connection per request.
    with connection_slot():
        try:
            conn = psycopg.connect(db_url(), connect_timeout=CONNECT_TIMEOUT)
        except (psycopg.Error, RuntimeError) as e:
            # One line per failure, without a traceback (it repeats the message, host and all).
            if isinstance(e, psycopg.OperationalError) and transient(e):
                log.warning("pos: the database cannot be reached, answered 503: %s", _cause(e))
                raise unavailable(RETRY_AFTER) from None
            # Login, database name, `pg_hba`, a bad or missing URL: a device retrying never
            # fixes these, so they are the contract's 500 and an ERROR. Never the URL or the
            # password, nor the host or user (`_cause`).
            log.error(
                "pos: cannot connect to the database (login or configuration), answered 500: %s",
                _cause(e),
            )
            raise _not_configured() from None
        try:
            with conn:
                conn.execute(f"set role {BACKEND_ROLE}")
                conn.commit()
                yield conn
        except psycopg.OperationalError as e:
            # #593: the connection dropped or the server went away mid-request (a restart, a
            # failover, a cut): whatever was open rolled back, and the device retries. A push
            # whose commit was cut retries harmlessly (push keys, facts merged by id).
            if not transient(e):
                raise
            log.warning("pos: the database went away mid-request, answered 503: %s", _cause(e))
            raise unavailable(RETRY_AFTER) from None


PosConnection = Annotated[Conn, Depends(pos_connection, scope="function")]


def _all_token_hashes() -> list[str] | None:
    """#335: the token hash of every paired device (`pos_strangers` loads them before refusing a
    token it does not know). One of the POS connections, or `None` when every one is in use or
    the database fails: the caller is refused as before."""
    slots = connection_slots()
    if not slots.acquire(blocking=False):
        return None
    try:
        with (
            psycopg.connect(db_url(), connect_timeout=CONNECT_TIMEOUT) as conn,
            conn.transaction(),
        ):
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute("set local statement_timeout = '2s'")
            rows = conn.execute(
                "select token_hash from public.pos_device where revoked_at is null"
            ).fetchall()
        return [row[0] for row in rows]
    except (psycopg.Error, RuntimeError) as e:
        log.warning("pos: could not load the known device tokens: %s", _cause(e))
        return None
    finally:
        slots.release()


SEEN_EVERY = "1 minute"
"""TM-635: `pos_device.last_seen_at` is written at most this often per device."""


def _mark_seen(conn: Conn, device_id: UUID) -> None:
    """The device just used its token: `last_seen_at = now()` when the stored one is older than
    `SEEN_EVERY` (a busy tablet costs one write a minute, not one per request). A row another
    transaction holds (a push, a rename or an un-pairing keeps it `for no key update`) is
    skipped, never waited for: the next call marks it, and a read never waits on a push."""
    conn.execute(
        f"""with due as (
              select id from public.pos_device
              where id = %s and revoked_at is null and (last_seen_at is null
                                 or last_seen_at < now() - interval '{SEEN_EVERY}')
              for no key update skip locked)
            update public.pos_device d set last_seen_at = now()
            from due where d.id = due.id""",
        (device_id,),
    )


OUTBOX_REPORT_EVERY = "20 seconds"
"""#879: an unchanged outbox report is written again only when the last one is this old."""


def note_outbox(
    conn: Conn,
    device_id: UUID,
    hashed: str,
    count: int | None,
    oldest_at: dt.datetime | None,
) -> None:
    """#879: keep what this pull said of the device's outbox, replacing the last (contract
    section 9). A pull that says nothing stores a null count: the device is not fresh. Written
    only when the answer changed or the last report is `OUTBOX_REPORT_EVERY` old (a tablet
    pulls every few seconds; the gate allows 90). It waits up to a second for a push that holds
    the row, never skips: a skipped write would leave an old "empty" standing while the device
    sends a payment, the very case the freshness gate exists for. A wait that runs out is
    logged and never fails the pull. Written only for the token the device was found by (#911):
    a pull found before an un-pairing and a pairing again says nothing of the new pairing, and a
    report from before the pairing is written again, whatever its age."""
    # #904: a write that gives up here is safe: the push holding the row emptied
    # `outbox_reported_at` when it began (`app.pos_push_begin`), and the gate
    # (`app.pos_device_outbox_is_fresh`) calls a device whose row is held not fresh.
    waiting = oldest_at if count else None
    try:
        with conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute("set local lock_timeout = '1s'")
            conn.execute(
                f"""update public.pos_device
                    set outbox_count = %(count)s, outbox_oldest_at = %(oldest)s,
                        outbox_reported_at = now()
                    where id = %(id)s and token_hash = %(hash)s and revoked_at is null
                      and (outbox_count is distinct from %(count)s
                           or outbox_oldest_at is distinct from %(oldest)s
                           or outbox_reported_at is null
                           or outbox_reported_at <= paired_at
                           or outbox_reported_at < now() - interval '{OUTBOX_REPORT_EVERY}')""",
                {"id": device_id, "hash": hashed, "count": count, "oldest": waiting},
            )
    except psycopg.Error as e:
        log.warning("pos: could not keep the outbox of device %s: %s", device_id, _cause(e))


def find_device(conn: Conn, token: str) -> PosDevice:
    """The device behind a token, in a short transaction of its own as `service_role`."""
    with conn.transaction():
        conn.execute(f"set local role {BACKEND_ROLE}")
        row = conn.execute(
            """select id, tenant_id, location_id, revoked_at, verifier_key_salt,
                      verifier_key_version, token_hash
               from public.pos_device where token_hash = %s""",
            (token_hash(token),),
        ).fetchone()
        if row is not None and row[3] is None:
            _mark_seen(conn, row[0])
    if row is None:
        raise unauthenticated()
    if row[3] is not None:
        raise device_revoked()
    return PosDevice(
        id=row[0],
        tenant_id=row[1],
        location_id=row[2],
        verifier_key_salt=bytes(row[4]),
        verifier_key_version=row[5],
        token_hash=row[6],
    )


def client_address(request: Request) -> str:
    """The address the caller is counted under (`caller_address`, #583): never one it can
    choose, a caller sending from Cloudflare's own ranges included."""
    return caller_address(request)


def refuse_stranger(request: Request, token: str) -> None:
    """#335: `429` for a token this process does not know from an address over the limit on
    unknown tokens, before a connection. It may load every token hash first (`pos_strangers`)."""
    host = client_address(request)
    refusal = pos_strangers.check(host, token_hash(token), _all_token_hashes)
    if refusal is None:
        return
    if refusal.first:
        try:  # the keyed /64 and /48 these limits count, never the address itself
            keys = server_secrets()
            address = keys.pairing_address(pos_strangers.address_key(host))
            site = keys.pairing_address(refusal.site) if refusal.site else "-"
        except RuntimeError:
            address = site = "?"
        log.warning(
            "pos.token_unknown_held_back limit=%s address=%s site=%s retry_after=%d",
            refusal.limit,
            address,
            site,
            refusal.seconds,
        )
    raise pos_strangers.rate_limited(refusal.seconds)


def device_token(
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(device_bearer)],
    request: Request,
) -> str:
    if auth is None or not well_formed(auth.credentials):
        raise unauthenticated()  # not a token the server issues: no connection is opened
    refuse_stranger(request, auth.credentials)
    return auth.credentials


def stranger_slot(token: Annotated[str, Depends(device_token)]) -> Iterator[Callable[[], None]]:
    """#583: a token this process does not know holds one of the connections kept for such
    tokens (`pos_strangers.take_slot`) until its lookup ends; this yields the release. All in
    use and still unknown after a load: `503` with `Retry-After`, before a connection."""
    release = pos_strangers.take_slot(token_hash(token), _all_token_hashes)
    if release is None:
        raise unavailable(RETRY_AFTER)
    try:
        yield release
    finally:
        release()


StrangerSlot = Annotated[Callable[[], None], Depends(stranger_slot, scope="function")]


def this_device(
    token: Annotated[str, Depends(device_token)],  # first: no token, no connection opened
    release: StrangerSlot,  # before the connection: an unknown token waits for no slot
    conn: PosConnection,
    request: Request,
) -> PosDevice:
    try:
        device = find_device(conn, token)
    except ApiError as e:
        # #335: unknown or un-paired (a stolen tablet's token once un-paired: no per-tablet
        # limit counts it), counted against the address
        if e.body.code in (ErrorCode.unauthenticated, ErrorCode.device_revoked):
            pos_strangers.count(client_address(request), token_hash(token))
        raise
    finally:
        release()  # #583: the lookup is over, found or not
    pos_strangers.known(token_hash(token))
    return device


ThisDevice = Annotated[PosDevice, Depends(this_device)]


def pos_clock() -> dt.datetime:
    """The server's clock: a push's `received_at` (`clock_skew`) and every `server_time`."""
    return dt.datetime.now(dt.UTC)


PosClock = Annotated[dt.datetime, Depends(pos_clock)]


def pos_secrets() -> ServerSecrets:
    """The server secret, or `500` before anything is read: without it no PIN verifier can be
    made and no proof checked, so a push would store every document as unverified (#295)."""
    try:
        return server_secrets()
    except RuntimeError:
        log.exception("pos: the server secret is missing or malformed")
        raise _not_configured() from None


PosSecrets = Annotated[ServerSecrets, Depends(pos_secrets)]
