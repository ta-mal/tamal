"""Signs test tokens as Supabase Auth does (ES256), and points the verifier at the key."""

import datetime as dt
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import jwt
import psycopg
from cryptography.hazmat.primitives.asymmetric import ec

from mermia_api.v1.session import TokenVerifier

ISSUER = "http://supabase.test/auth/v1"
KEY = ec.generate_private_key(ec.SECP256R1())
VERIFIER = TokenVerifier(lambda _token: KEY.public_key(), ISSUER)


def token(subject: UUID | str, **overrides: Any) -> str:
    now = dt.datetime.now(dt.UTC)
    claims: dict[str, Any] = {
        "sub": str(subject),
        "aud": "authenticated",
        "iss": ISSUER,
        "role": "authenticated",
        "iat": now,
        "exp": now + dt.timedelta(hours=1),
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, KEY, algorithm="ES256", headers={"kid": "test"})


@contextmanager
def linked_accounts(admin: psycopg.Connection[Any], *users: UUID) -> Iterator[dict[UUID, UUID]]:
    """Gives each of `users` a test account (app_user id -> auth user id) and, however it ends,
    puts back the login each had: a seed user may be linked to a real local account (TM-1240)."""
    found = admin.execute(
        "select auth_user_id, id from public.app_user where id = any(%s)", (list(users),)
    ).fetchall()
    link = "update public.app_user set auth_user_id = %s where id = %s"
    try:
        linked = {user: uuid4() for user in users}
        for user, account in linked.items():
            admin.execute(link, (account, user))
        yield linked
    finally:
        for row in found:
            admin.execute(link, row)
