"""Signs test tokens as Supabase Auth does (ES256), and points the verifier at the key."""

import datetime as dt
from typing import Any
from uuid import UUID

import jwt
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
