"""TM-161, TM-162: what the `/v1/pos/*` route tests share. A rig device gets a token the test
knows, the app gets the database of the test and a server secret of the test, and a PIN is
sealed the way the server seals it (`mermia_api.server_secret`)."""

import datetime as dt
import os
import secrets
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import psycopg
from fastapi.testclient import TestClient
from push_rig import T0, Rig

from mermia_api.main import app
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1.devices import _lazy_pos_secrets, pairing_connect
from mermia_api.v1.pos_device import (
    new_device_token,
    pos_clock,
    pos_connection,
    pos_secrets,
    token_hash,
)
from mermia_api.v1.staff import lazy_secrets
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, as_json

SECRETS = ServerSecrets({1: secrets.token_bytes(32)})
TODAY = T0.date()


def give_token(rig: Rig, device: UUID) -> str:
    """A fresh token for a rig device: the test's to send, the hash the database's."""
    token = new_device_token()
    rig.token_hashes[device] = token_hash(token)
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


def session(rig: Rig, device: UUID, who: UUID, started: dt.datetime) -> p.PinSession:
    """What `device` writes when `who` types their PIN on it, with the real verifier key."""
    session_id = uuid4()
    message = pin.session_message(session_id, who, device, started)
    return p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=device,
        started_at=started,
        proof=pin.prove(proof_key(rig, device, who), message),
    )


def push_body(
    device: UUID,
    location: UUID,
    *,
    orders: Iterable[p.Order] = (),
    sessions: Iterable[p.PinSession] = (),
    sent: dt.datetime = T0,
) -> dict[str, Any]:
    return PushRequest(
        device_id=device,
        location_id=location,
        sent_at=sent,
        orders=as_json(orders),
        pin_sessions=as_json(sessions),
    ).model_dump(mode="json")


def auth(token: str, **headers: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", **headers}


@dataclass
class Clock:
    """What the app's requests take as today: the business day every query reads (`app.today`)
    and the server's clock. A test may change both between requests."""

    today: dt.date = TODAY
    now: dt.datetime = T0 + dt.timedelta(minutes=1)  # within the clock_skew tolerance of T0


@contextmanager
def client(db_url: str, clock: Clock) -> Iterator[TestClient]:
    """The app against the test database, with the test's secret and clock. The connection is the
    app's own (`pos_connection`: the cap, `service_role` from the start) with the test's today."""
    assert os.environ.get("MERMIA_DB_URL") == db_url, "the app reads the test's database"

    def connection() -> Iterator[psycopg.Connection[Any]]:
        with contextmanager(pos_connection)() as conn:
            conn.execute("select set_config('app.today', %s, false)", (clock.today.isoformat(),))
            conn.commit()
            yield conn

    overrides: dict[Callable[..., Any], Callable[..., Any]] = {
        pos_connection: connection,
        pairing_connect: lambda: contextmanager(connection),  # pairing opens it by itself
        pos_secrets: lambda: SECRETS,
        lazy_secrets: lambda: lambda: SECRETS,  # staff PINs
        _lazy_pos_secrets: lambda: lambda: SECRETS,  # typed pairing codes
        pos_clock: lambda: clock.now,
    }
    app.dependency_overrides.update(overrides)
    try:
        with TestClient(app) as c:
            yield c
    finally:
        for dependency in overrides:
            app.dependency_overrides.pop(dependency, None)
