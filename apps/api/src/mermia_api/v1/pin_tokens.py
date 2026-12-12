"""#590: the token a PIN session gets for the back office (docs/tamal/03-api-contract.md section
5.7, `StaffSession`), and who it stands for when it comes back where `userAuth` is asked.

`POST /v1/pos/sessions` (`pos_sessions`) mints one; `session.open_session` takes it. It is
`tamal_pin_` and 32 random bytes in base64url; the database keeps only its SHA-256
(`pos_session_token.token_hash`) and its `expires_at`. Every call with it checks again, in one
query, that:

- the token is known and not past `expires_at`, and its PIN session is not over
  (`started_at + pin_session_max`): else `401 session_expired`;
- the device it was given through is still paired: else `401 device_revoked` (un-pairing also
  deletes the device's tokens, which then answer `401 unauthenticated`; so does setting the
  person's PIN again or clearing it, #593, `app.pin_change_ends_tokens`);
- the person is still active, has a POS role and works at the device's location: else
  `401 session_expired` (asking again with the same PIN session is then refused too, and the
  app asks for the PIN).

A token the server does not know costs a database connection and a lookup (a Supabase token is
checked locally first, this one cannot be), so before any connection (`holder_of`):

- a token of another shape is `401` at once;
- the PIN tokens that failed (unknown, or of an un-paired device; not one that ran out) are
  counted by the caller's address as `pos_strangers` counts unknown device tokens (#335), in a
  limiter of their own (`pos_strangers.pin_strangers`): an address with `pos_strangers.MOST` of
  them in a minute gets `429` with `Retry-After` for a PIN token this process does not know.
  One it minted is never held back, nor one the database holds unexpired (loaded, as the device
  limiter loads paired tokens, only while an address is over the limit; each load replaces the
  last, so the memory stays bounded);
- the lookup runs in a short connection of its own, at most `pos_config.max_connections()` at
  once, and a token this process does not know holds one of the few kept for such tokens too
  (#583's share, 3 of 10), so a flood from many addresses leaves the rest to tokens it gave;
  past either, `503` with `Retry-After`.
- the address is `caller_address`'s (#583): what Render's and Cloudflare's hops report.
In this process, like the other limits (one worker, `scripts/tests/test_deploy_config.py`).
"""

import datetime as dt
import hashlib
import logging
import re
import secrets
import threading
from collections.abc import Callable
from dataclasses import dataclass
from functools import cache, partial
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import Role
from tamal_pos_core.context import DEFAULT_PIN_SESSION_MAX

from . import pos_config, pos_strangers
from .errors import ApiError, unauthenticated, unavailable

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]

CONNECT_TIMEOUT = 5
STATEMENT_TIMEOUT = "2s"
RETRY_AFTER = 2

TOKEN_PREFIX = "tamal_pin_"
_TOKEN = re.compile(rf"{TOKEN_PREFIX}[A-Za-z0-9_-]{{43}}")
TOKEN_LIFETIME = dt.timedelta(minutes=10)
"""How long a token works before the device asks for another (the mock's `STAFF_TOKEN_MINUTES`)."""
SESSION_MAX = DEFAULT_PIN_SESSION_MAX
"""A PIN session gets tokens until `started_at` plus this (12 hours)."""


def session_expired(message: str = "the PIN session is over") -> ApiError:
    return ApiError(  # the mock's words (`tamal_mock_api.devices`)
        401, ErrorCode.session_expired, message, "Escribe tu PIN de nuevo."
    )


def is_pin_token(token: str) -> bool:
    """A bearer that claims to be a PIN session's token (a Supabase token never starts so)."""
    return token.startswith(TOKEN_PREFIX)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_token() -> str:
    token = TOKEN_PREFIX + secrets.token_urlsafe(32)
    pos_strangers.pin_strangers.mint(token_hash(token))
    return token


@dataclass(frozen=True, slots=True)
class PinHolder:
    """Who a PIN session's token stands for, as the database says now."""

    staff_id: UUID
    display_name: str
    role: Role
    tenant_id: UUID
    tenant_name: str
    location_id: UUID
    device_id: UUID


def well_formed(token: str) -> bool:
    return _TOKEN.fullmatch(token) is not None


@cache
def lookup_slots() -> threading.BoundedSemaphore:
    """The connections PIN token lookups may hold at once, as many as the POS routes'."""
    return threading.BoundedSemaphore(pos_config.max_connections())


@cache
def stranger_slots() -> threading.BoundedSemaphore:
    """Of `lookup_slots`, those a PIN token this process does not know may hold (3 of 10)."""
    connections = pos_config.max_connections()
    return threading.BoundedSemaphore(pos_strangers.stranger_connections(connections))


def _connect(url: str) -> Conn:
    return psycopg.connect(url, connect_timeout=CONNECT_TIMEOUT, autocommit=False)


def _live_hashes(url: str) -> list[str] | None:
    """Every PIN token not expired (`pos_strangers` checks a token it does not know against them
    before refusing it: one given before a restart is never held back). `None` when every lookup
    connection is in use or the database fails: the caller is refused as before."""
    slots = lookup_slots()
    if not slots.acquire(blocking=False):
        return None
    try:
        with _connect(url) as conn, conn.transaction():
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            rows = conn.execute(
                "select token_hash from public.pos_session_token where expires_at > now()"
            ).fetchall()
        return [row[0] for row in rows]
    except psycopg.Error:
        log.warning("pin tokens: could not load the live tokens")
        return None
    finally:
        slots.release()


def holder_of(url: str, token: str, host: str) -> PinHolder:
    """Who a PIN token stands for, or the contract's `401`, looked up in a short connection of
    its own, under `lookup_slots`. Before any connection: a token of another shape is `401`, and
    an address over the limit on failed PIN tokens gets `429` for one this process does not know.
    Every connection in use, a lookup past `STATEMENT_TIMEOUT` or a connect that fails for a
    while (`pos_device.transient`): `503` with `Retry-After`, nothing read. A refusal counts
    against `host`."""
    hashed = token_hash(token)
    if not well_formed(token):
        pos_strangers.pin_strangers.count(host, hashed)
        raise unauthenticated()
    load = partial(_live_hashes, url)
    refusal = pos_strangers.pin_strangers.check(host, hashed, load)
    if refusal is not None:
        raise pos_strangers.rate_limited(refusal.seconds)
    release = _take_slots(hashed, load)
    if release is None:
        log.warning("pin tokens: the lookup connections are in use, answered 503")
        raise unavailable(RETRY_AFTER)
    try:
        with _connect(url) as conn, conn.transaction():
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            return find_holder(conn, token, host)
    except psycopg.errors.QueryCanceled:
        log.warning("pin tokens: a lookup ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    except psycopg.OperationalError as e:
        from .pos_device import transient  # not at the top: pos_device imports `session`

        if not transient(e):
            raise
        log.warning("pin tokens: the database could not be reached, answered 503")
        raise unavailable(RETRY_AFTER) from None
    finally:
        release()


def _take_slots(hashed: str, load: Callable[[], list[str] | None]) -> Callable[[], None] | None:
    """A lookup slot, and for a token this process does not know one of the few kept for such
    tokens too (#583's share, `pos_strangers.stranger_connections`), so a flood from many
    addresses leaves the rest to tokens it gave. The share full: the live tokens are loaded if a
    load is due, and one found there goes on without it. Their release, or `None` (`503`)."""
    taken: list[threading.BoundedSemaphore] = []
    strangers = pos_strangers.pin_strangers
    if not strangers.knows(hashed):
        share = stranger_slots()
        if share.acquire(blocking=False):
            taken.append(share)
        elif not strangers.recognise(hashed, load):
            return None
    slots = lookup_slots()
    if not slots.acquire(blocking=False):
        for held in taken:
            held.release()
        return None
    taken.append(slots)

    def release() -> None:
        while taken:
            taken.pop().release()

    return release


def find_holder(conn: Conn, token: str, host: str) -> PinHolder:
    """The person behind a PIN token, or the contract's `401`. A token the server does not hold
    (or of an un-paired device) counts against `host`; a token it gave that ran out does not:
    tablets behind one address renewing at once are no flood."""
    try:
        return _find(conn, token)
    except ApiError as e:
        if e.body.code is not ErrorCode.session_expired:
            pos_strangers.pin_strangers.count(host, token_hash(token))
        raise


def _find(conn: Conn, token: str) -> PinHolder:
    """A token given before the device's latest pairing is unknown: un-pairing deletes the
    device's tokens, and this keeps one that raced it from working after a new pairing."""
    if not well_formed(token):
        raise unauthenticated()
    row = conn.execute(
        """select t.expires_at > now() and ps.started_at + %s >= now(),
                  d.revoked_at is null,
                  s.is_active and s.pos_role is not null and s.pin_key_sealed is not null
                  and exists (
                    select 1 from public.staff_location sl
                    where sl.tenant_id = t.tenant_id and sl.staff_id = s.id
                      and sl.location_id = d.location_id),
                  s.id, s.display_name, s.pos_role::text, ten.id, ten.name, d.location_id, d.id
           from public.pos_session_token t
           join public.pos_pin_session ps on ps.tenant_id = t.tenant_id and ps.id = t.pin_session_id
           join public.pos_device d on d.tenant_id = t.tenant_id and d.id = t.device_id
           join public.staff s on s.tenant_id = t.tenant_id and s.id = t.staff_id
           join public.tenant ten on ten.id = t.tenant_id
           where t.token_hash = %s and ps.device_id = t.device_id and ps.staff_id = t.staff_id
             and t.created_at >= d.paired_at""",
        (SESSION_MAX, token_hash(token)),
    ).fetchone()
    if row is None:
        raise unauthenticated()
    current, paired, may = row[0], row[1], row[2]
    if not paired:
        # `pos_device.device_revoked`'s words; not imported: pos_device imports `session`, which
        # imports this module
        raise ApiError(
            401,
            ErrorCode.device_revoked,
            "this device was un-paired",
            "Este dispositivo fue desvinculado. Hay que vincularlo de nuevo.",
        )
    if not current or not may:
        raise session_expired()
    return PinHolder(
        staff_id=row[3],
        display_name=row[4],
        role=Role(row[5]),
        tenant_id=row[6],
        tenant_name=row[7],
        location_id=row[8],
        device_id=row[9],
    )
