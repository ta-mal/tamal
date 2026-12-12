"""#590: the token a PIN session gets for the back office (docs/tamal/03-api-contract.md section
5.7, `StaffSession`), and who it stands for when it comes back where `userAuth` is asked.

`POST /v1/pos/sessions` (`pos_sessions`) mints one; `session.open_session` takes it. It is
`tamal_pin_` and 32 random bytes in base64url; the database keeps only its SHA-256
(`pos_session_token.token_hash`) and its `expires_at`. Every call with it checks again, in one
query, that:

- the token is known and not past `expires_at`, and its PIN session is not over
  (`started_at + pin_session_max`): else `401 session_expired`;
- the device it was given through is still paired: else `401 device_revoked` (un-pairing also
  deletes the device's tokens, which then answer `401 unauthenticated`);
- the person is still active, has a POS role and works at the device's location: else
  `401 session_expired` (asking again with the same PIN session is then refused too, and the
  app asks for the PIN).

A token the server does not know costs a database connection and a lookup (a Supabase token is
checked locally first, this one cannot be), so the PIN tokens that fail are counted by the
caller's address as `pos_strangers` counts unknown device tokens (#335), in a limiter of their
own (`pos_strangers.pin_strangers`): an address with `pos_strangers.MOST` failed PIN tokens in
a minute gets `429` with `Retry-After` for any PIN token this process did not mint, before a
connection. One minted here is never held back (tokens last minutes: the newest `MINTED_KEPT`
are kept; a token seen working is not added, so the memory stays bounded).
In this process, like the other limits (one worker, `scripts/tests/test_deploy_config.py`).
"""

import datetime as dt
import hashlib
import re
import secrets
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import Role
from tamal_pos_core.context import DEFAULT_PIN_SESSION_MAX

from . import pos_strangers
from .errors import ApiError, unauthenticated

Conn = psycopg.Connection[Any]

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


def _nothing_to_load() -> tuple[str, ...]:
    """The PIN tokens a restart forgot are not loaded: one held back asks for a new one."""
    return ()


def refuse_stranger(host: str, token: str) -> None:
    """`429` for a PIN token this process did not mint, from an address over the limit."""
    refusal = pos_strangers.pin_strangers.check(host, token_hash(token), _nothing_to_load)
    if refusal is not None:
        raise pos_strangers.rate_limited(refusal.seconds)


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


def find_holder(conn: Conn, token: str, host: str) -> PinHolder:
    """The person behind a PIN token, or the contract's `401`. A refusal counts against `host`."""
    try:
        return _find(conn, token)
    except ApiError:
        pos_strangers.pin_strangers.count(host, token_hash(token))
        raise


def _find(conn: Conn, token: str) -> PinHolder:
    if _TOKEN.fullmatch(token) is None:
        raise unauthenticated()
    row = conn.execute(
        """select t.expires_at > now() and ps.started_at + %s >= now(),
                  d.revoked_at is null,
                  s.is_active and s.pos_role is not null and exists (
                    select 1 from public.staff_location sl
                    where sl.tenant_id = t.tenant_id and sl.staff_id = s.id
                      and sl.location_id = d.location_id),
                  s.id, s.display_name, s.pos_role::text, ten.id, ten.name, d.location_id, d.id
           from public.pos_session_token t
           join public.pos_pin_session ps on ps.tenant_id = t.tenant_id and ps.id = t.pin_session_id
           join public.pos_device d on d.tenant_id = t.tenant_id and d.id = t.device_id
           join public.staff s on s.tenant_id = t.tenant_id and s.id = t.staff_id
           join public.tenant ten on ten.id = t.tenant_id
           where t.token_hash = %s and ps.device_id = t.device_id and ps.staff_id = t.staff_id""",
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
