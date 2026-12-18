"""Who is calling, and the database connection a request works through.

A request with an account session (Supabase Auth JWT) goes like this:

1. The token's signature is checked against Supabase's public keys (JWKS), locally: no call to
   Supabase per request. `aud` must be `authenticated`, and `exp` and `sub` must be there.
2. The account's membership is read: tenant, role and locations. The tenant comes from the
   account, never from the request (one account belongs to one tenant).
3. The rest of the request runs as the database role `authenticated`, with claims the API sets
   from that membership. Every row-level security policy then filters by tenant and location,
   so a query that forgets a filter still cannot read another tenant's rows.

A PIN session's token (#590, `pin_tokens`, contract section 5.7) goes the same way with what the
database says of it now: the staff member, their POS role, and the location of the device the
token was given through, alone. The claims say `session: "pin"` and carry no `app_user_id`, so
`app.has_permission` withholds `PIN_SESSION_EXCLUDED_PERMISSIONS` and every database writer
(`app.api_caller`) refuses it. A PIN session reads: any other method answers `403 forbidden`
before the database is touched (every write outside `/v1/pos/*` needs a person's own account),
and its permission list leaves out those writes too (`PIN_SESSION_HELD_WRITES`, #593).
"""

import json
import os
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import cache
from typing import Annotated, Any
from uuid import UUID

import jwt
import psycopg
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from mermia_contracts import envvars
from tamal_contracts.identity import SessionKind
from tamal_contracts.permissions import Permission, Role, permissions_of, pin_session_permissions

from . import pin_tokens
from .caller_address import caller_address
from .errors import forbidden, request_id, unauthenticated

READ_METHODS = frozenset({"GET"})
"""What a PIN session may send outside `/v1/pos/*`."""

Conn = psycopg.Connection[Any]

user_bearer = HTTPBearer(
    scheme_name="userAuth",
    auto_error=False,
    description="A person's session token (Supabase Auth JWT).",
)


class TokenVerifier:
    """Checks a Supabase Auth JWT and returns its subject: the account's auth user id."""

    ALGORITHMS = ("ES256", "RS256")
    """Supabase's asymmetric signing keys. A symmetric (HS256) token is refused."""

    def __init__(self, key_for: Callable[[str], Any], issuer: str) -> None:
        self._key_for = key_for
        self._issuer = issuer

    def subject(self, token: str) -> UUID:
        try:
            claims = jwt.decode(
                token,
                self._key_for(token),
                algorithms=list(self.ALGORITHMS),
                audience="authenticated",
                issuer=self._issuer,
                options={"require": ["exp", "sub", "aud", "iss"]},
            )
            return UUID(claims["sub"])
        except (jwt.PyJWTError, ValueError, TypeError) as exc:
            raise unauthenticated() from exc


@cache
def token_verifier() -> TokenVerifier:
    """Keys from `TAMAL_SUPABASE_URL`'s JWKS, cached by the client (refreshed when a token
    names a key it does not know, so a key rotation needs no restart)."""
    base = os.environ.get("TAMAL_SUPABASE_URL", "").rstrip("/")
    if not base:
        raise RuntimeError("TAMAL_SUPABASE_URL is not set")
    keys = jwt.PyJWKClient(f"{base}/auth/v1/.well-known/jwks.json", cache_keys=True)
    return TokenVerifier(lambda t: keys.get_signing_key_from_jwt(t).key, f"{base}/auth/v1")


def db_url() -> str:
    url = envvars.read("DB_URL")
    if not url:
        raise RuntimeError("TAMAL_DB_URL is not set")
    return url


@dataclass(frozen=True, slots=True)
class Caller:
    """The account behind a request, as its membership says; or, for a PIN session, the staff
    member (`user_id` is then their staff id) at the device's location."""

    user_id: UUID
    user_name: str
    user_email: str | None
    tenant_id: UUID
    tenant_name: str
    role: Role
    all_locations: bool
    location_ids: tuple[UUID, ...]
    session: SessionKind = SessionKind.account
    staff_id: UUID | None = None
    device_id: UUID | None = None
    """For a PIN session: the device its token was given through."""

    @property
    def permissions(self) -> list[Permission]:
        if self.session is SessionKind.account:
            return permissions_of(self.role)
        return pin_session_permissions(self.role)  # anything else holds the fewer

    def claims(self, auth_user_id: UUID | None) -> dict[str, Any]:
        """What the database's policies read (`auth.jwt()`). `location_ids` null = all. A PIN
        session has no account: no `sub` and no `app_user_id`, so no writer takes it."""
        account = (
            {}
            if auth_user_id is None or self.session is not SessionKind.account
            else {
                "sub": str(auth_user_id),
                "app_user_id": str(self.user_id),
            }
        )
        return {
            **account,
            "role": "authenticated",
            "tenant_id": str(self.tenant_id),
            "app_role": self.role.value,
            "session": self.session.value,
            "location_ids": None if self.all_locations else [str(i) for i in self.location_ids],
        }


@dataclass(frozen=True, slots=True)
class Session:
    caller: Caller
    conn: Conn
    """In a transaction as `authenticated`, with the caller's claims."""
    request_id: str

    def require(self, permission: Permission) -> None:
        if permission not in self.caller.permissions:
            raise forbidden()


def load_caller(conn: Conn, auth_user_id: UUID) -> Caller:
    row = conn.execute(
        """select u.id, u.name, u.email, t.id, t.name, m.role::text, m.all_locations,
                  coalesce(m.location_ids, '{}')
           from public.app_user u
           join public.membership m on m.user_id = u.id
           join public.tenant t on t.id = m.tenant_id
           where u.auth_user_id = %s""",
        (auth_user_id,),
    ).fetchone()
    if row is None:
        raise unauthenticated()  # a real Supabase account that is nobody's member
    return Caller(
        user_id=row[0],
        user_name=row[1],
        user_email=row[2],
        tenant_id=row[3],
        tenant_name=row[4],
        role=Role(row[5]),
        all_locations=row[6],
        location_ids=tuple(row[7]),
    )


def pin_caller(holder: pin_tokens.PinHolder) -> Caller:
    """A PIN session as a caller: the person, at the device's location alone."""
    return Caller(
        user_id=holder.staff_id,
        user_name=holder.display_name,
        user_email=None,
        tenant_id=holder.tenant_id,
        tenant_name=holder.tenant_name,
        role=holder.role,
        all_locations=False,
        location_ids=(holder.location_id,),
        session=SessionKind.pin,
        staff_id=holder.staff_id,
        device_id=holder.device_id,
    )


def open_session(
    request: Request,
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(user_bearer)],
    verifier: Annotated[TokenVerifier, Depends(token_verifier)],
) -> Iterator[Session]:
    """One transaction per request: committed when the route returns, rolled back when it
    raises. It ends before the answer is sent, so a client never gets a 201 for a write that
    did not commit."""
    if auth is None:
        raise unauthenticated()
    token = auth.credentials
    if pin_tokens.is_pin_token(token):
        host = caller_address(request)  # as `pos_device.client_address` (#583)
        if request.method not in READ_METHODS:
            # A PIN session reads; a write needs the person's own account (#593, proposed). From
            # the token's shape alone, before any lookup: an expired or unknown one is `403` too.
            raise forbidden()
        holder: pin_tokens.PinHolder | None = pin_tokens.holder_of(db_url(), token, host)
        auth_user_id = None
    else:
        holder = None
        auth_user_id = verifier.subject(token)
    # shortcut: one connection per request, no pool; add psycopg_pool with staging (TM-151).
    with psycopg.connect(db_url()) as conn:
        if holder is not None:
            caller = pin_caller(holder)
        else:
            assert auth_user_id is not None
            caller = load_caller(conn, auth_user_id)
        conn.execute("set local role authenticated")
        conn.execute(
            "select set_config('request.jwt.claims', %s, true)",
            (json.dumps(caller.claims(auth_user_id)),),
        )
        yield Session(caller=caller, conn=conn, request_id=request_id(request))


UserSession = Annotated[Session, Depends(open_session, scope="function")]
