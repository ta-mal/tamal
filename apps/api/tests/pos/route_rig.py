"""TM-161, TM-162: what the `/v1/pos/*` route tests share. A rig device gets a token the test
knows, the app gets the database of the test and a server secret of the test, and a PIN is
sealed the way the server seals it (`mermia_api.server_secret`)."""

import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID

import psycopg
from fastapi.testclient import TestClient
from push_rig import Rig

from mermia_api.main import app
from mermia_api.server_secret import ServerSecrets, server_secrets
from mermia_api.v1.pos_device import pos_connection, token_hash
from tamal_contracts import pin

SECRETS = ServerSecrets({1: secrets.token_bytes(32)})


def give_token(rig: Rig, device: UUID) -> str:
    """A fresh token for a rig device: the test's to send, the hash the database's."""
    token = secrets.token_urlsafe(32)
    rig.conn.execute(
        "update public.pos_device set token_hash = %s where id = %s", (token_hash(token), device)
    )
    rig.conn.commit()
    return token


def seal_pins(rig: Rig) -> None:
    """Seal the rig people's pin keys with the test's secret, as `PUT /v1/staff/{id}/pin` will."""
    for person, key in rig.pin_keys.items():
        rig.conn.execute(
            "update public.staff set pin_key_sealed = %s where id = %s",
            (SECRETS.seal_pin_key(rig.tenant, person, key), person),
        )
    rig.conn.commit()


def verifier_key(rig: Rig, device: UUID) -> bytes:
    return SECRETS.verifier_key(device, rig.salts[device], 1)


def proof_key(rig: Rig, device: UUID, person: UUID) -> bytes:
    return pin.proof_key(verifier_key(rig, device), rig.pin_keys[person])


def auth(token: str, **headers: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", **headers}


@contextmanager
def client(db_url: str, today: list[str]) -> Iterator[TestClient]:
    """The app against the test database. `today` is a one-item list the test may change: the
    business day every request reads (`app.today`), so a test can turn the day."""

    def connection() -> Iterator[psycopg.Connection[Any]]:
        with psycopg.connect(db_url) as conn:
            conn.execute("select set_config('app.today', %s, false)", (today[0],))
            conn.commit()
            yield conn

    app.dependency_overrides[pos_connection] = connection
    app.dependency_overrides[server_secrets] = lambda: SECRETS
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.pop(pos_connection, None)
        app.dependency_overrides.pop(server_secrets, None)
