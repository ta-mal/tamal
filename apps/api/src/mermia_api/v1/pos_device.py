"""Who is calling `/v1/pos/*`: the paired device its token names (docs/tamal/03-api-contract.md
section 2, Authentication, and section 5.8).

A device token is 32 random bytes that never expire; the database keeps only its SHA-256
(`pos_device.token_hash`), so the device is found by the hash. The device's row then says the
tenant and the location: nothing in a query or a body decides them. An un-paired device
(`revoked_at` set) answers `401 device_revoked`, which no other situation answers; a token the
server does not know answers `401 unauthenticated`.

The POS SQL runs as `service_role` (the device has no account and no claims), so this lookup is
the only thing that keeps a device to its own tenant and location.
"""

import datetime as dt
import hashlib
import logging
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from mermia_api.server_secret import ServerSecrets, server_secrets
from tamal_contracts.common import ErrorCode

from .errors import ApiError, unauthenticated
from .session import db_url

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]

BACKEND_ROLE = "service_role"

device_bearer = HTTPBearer(
    scheme_name="deviceAuth",
    auto_error=False,
    description="The token a POS device got when it was paired. It does not expire; "
    "un-pairing the device ends it.",
)


def device_revoked() -> ApiError:
    return ApiError(
        401,
        ErrorCode.device_revoked,
        "This device was un-paired.",
        "Este dispositivo ya no está vinculado. Pide a un gerente que lo vincule de nuevo.",
    )


@dataclass(frozen=True, slots=True)
class PosDevice:
    """A paired device, as its row says."""

    id: UUID
    tenant_id: UUID
    location_id: UUID
    verifier_key_salt: bytes
    verifier_key_version: int


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def pos_connection() -> Iterator[Conn]:
    """A connection with no transaction open: the POS layers open their own transactions
    (`sync_read` its two, `push_apply` one) and set their own role. Closed after the answer."""
    # shortcut: one connection per request, no pool; add psycopg_pool with staging (TM-151).
    with psycopg.connect(db_url()) as conn:
        yield conn


PosConnection = Annotated[Conn, Depends(pos_connection, scope="function")]


def find_device(conn: Conn, token: str) -> PosDevice:
    """The device behind a token, in a short transaction of its own as `service_role`."""
    with conn.transaction():
        conn.execute(f"set local role {BACKEND_ROLE}")
        row = conn.execute(
            """select id, tenant_id, location_id, revoked_at, verifier_key_salt,
                      verifier_key_version
               from public.pos_device where token_hash = %s""",
            (token_hash(token),),
        ).fetchone()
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
    )


def device_token(
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(device_bearer)],
) -> str:
    if auth is None:
        raise unauthenticated()
    return auth.credentials


def this_device(
    token: Annotated[str, Depends(device_token)],  # first: no token, no connection opened
    conn: PosConnection,
) -> PosDevice:
    return find_device(conn, token)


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
        raise ApiError(
            500,
            ErrorCode.internal,
            "The server is not configured for POS devices.",
            "El servidor no está listo para los dispositivos. Intenta más tarde.",
        ) from None


PosSecrets = Annotated[ServerSecrets, Depends(pos_secrets)]
