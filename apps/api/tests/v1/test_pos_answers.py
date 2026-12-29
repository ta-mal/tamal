"""TM-161, TM-162 round 2: what `/v1/pos/*` answers where the reviews found it off, without a
database (the push layer is stood in for).

- The push's Idempotency-Key takes what the mock takes: any string, empty or over 255 (skeptic).
- The error texts are the mock's, so the app shows the same words in dev and in production.
- A device paired under a secret version the server no longer holds gets the contract's 500
  body, not a bare one (security F4).
- A missing secret is 500 on the GETs too, before anything is read.
- A `Reader` never prints the device's verifier key (security F6).
"""

import dataclasses
import datetime as dt
import os
import secrets
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.pos import push_apply
from mermia_api.pos.documents import Reader
from mermia_api.server_secret import ServerSecrets, UnknownSecretVersion, server_secrets
from mermia_api.v1.pos_device import (
    PosDevice,
    new_device_token,
    pos_connection,
    pos_secrets,
    this_device,
)
from tamal_contracts import MIN_APP_VERSION
from tamal_contracts.sync import PushResponse

LOCATION = uuid4()
DEVICE = PosDevice(
    id=uuid4(),
    tenant_id=uuid4(),
    location_id=LOCATION,
    verifier_key_salt=secrets.token_bytes(32),
    verifier_key_version=1,
)
SNAPSHOT = f"/v1/pos/snapshot?location_id={LOCATION}"
PULL = f"/v1/pos/sync/pull?location_id={LOCATION}&cursor=c1.0.00000000"
PUSH = "/v1/pos/sync/push"
BODY = {
    "device_id": str(DEVICE.id),
    "location_id": str(LOCATION),
    "sent_at": "2026-12-03T14:00:00Z",
}
TOKEN = {"Authorization": f"Bearer {new_device_token()}"}


def _connection() -> Iterator[object]:
    yield object()  # never used: the layers below are stood in for


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[pos_connection] = _connection
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    app.dependency_overrides[this_device] = lambda: DEVICE
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


@pytest.fixture
def keys(monkeypatch: pytest.MonkeyPatch) -> list[str | None]:
    """The Idempotency-Key each push handed to the push layer."""
    seen: list[str | None] = []

    def apply(*_: object, idempotency_key: str | None = None, **__: object) -> PushResponse:
        seen.append(idempotency_key)
        return PushResponse(results=[], server_time=dt.datetime.now(dt.UTC))

    monkeypatch.setattr(push_apply, "apply_push", apply)
    return seen


def error(response: Any, status: int) -> dict[str, Any]:
    assert response.status_code == status, response.text
    body: dict[str, Any] = response.json()["error"]
    assert body["request_id"]
    return body


@pytest.mark.parametrize("key", ["", "k" * 256, "k" * 2000, "a key"])
def test_the_push_takes_any_idempotency_key_the_mock_takes(
    client: TestClient, keys: list[str | None], key: str
) -> None:
    answer = client.post(PUSH, json=BODY, headers={**TOKEN, "Idempotency-Key": key})
    assert answer.status_code == 200, answer.text
    assert keys == [key]


def test_a_push_without_a_key_has_none(client: TestClient, keys: list[str | None]) -> None:
    assert client.post(PUSH, json=BODY, headers=TOKEN).status_code == 200
    assert keys == [None]


def test_an_idempotency_conflict_says_what_the_mock_says(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def conflict(*_: object, **__: object) -> None:
        raise push_apply.IdempotencyConflict()

    monkeypatch.setattr(push_apply, "apply_push", conflict)
    body = error(client.post(PUSH, json=BODY, headers={**TOKEN, "Idempotency-Key": "k"}), 409)
    assert (body["code"], body["message"], body["message_es"]) == (
        "idempotency_conflict",
        "this Idempotency-Key was used for other documents",
        "No se pudo enviar. Se intentará de nuevo.",
    )


def test_an_old_app_is_told_what_the_mock_tells_it(client: TestClient) -> None:
    body = error(client.get(SNAPSHOT, headers={**TOKEN, "X-Tamal-App-Version": "0.0.1"}), 426)
    assert body["message"] == f"this app version is below {MIN_APP_VERSION}"
    assert body["message_es"] == "Hay que actualizar la app para seguir sincronizando."


@pytest.fixture
def retired(client: TestClient) -> UUID:
    """The device was paired under version 2; the server now holds only version 1."""
    paired_under_2 = dataclasses.replace(DEVICE, verifier_key_version=2)
    app.dependency_overrides[this_device] = lambda: paired_under_2
    return DEVICE.id


@pytest.mark.usefixtures("retired")
@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
def test_a_retired_secret_version_is_the_contracts_500_on_the_reads(
    client: TestClient, path: str, caplog: pytest.LogCaptureFixture
) -> None:
    body = error(client.get(path, headers=TOKEN), 500)
    assert body["code"] == "internal" and body["message_es"]
    assert str(DEVICE.id) in caplog.text  # support can find the device


@pytest.mark.usefixtures("retired")
def test_a_retired_secret_version_is_the_contracts_500_on_the_push(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def proofs(*_: object, **__: object) -> None:
        raise UnknownSecretVersion("no server secret of version 2")

    monkeypatch.setattr(push_apply, "apply_push", proofs)
    body = error(client.post(PUSH, json=BODY, headers=TOKEN), 500)
    assert body["code"] == "internal" and body["message_es"]


@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
def test_without_the_server_secret_the_reads_answer_500(
    monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    for name in [n for n in os.environ if n.startswith("TAMAL_SERVER_SECRET_V")]:
        monkeypatch.delenv(name)
    server_secrets.cache_clear()
    app.dependency_overrides[pos_connection] = _connection
    app.dependency_overrides[this_device] = lambda: DEVICE
    try:
        with TestClient(app) as c:
            assert error(c.get(path, headers=TOKEN), 500)["code"] == "internal"
    finally:
        app.dependency_overrides.clear()
        server_secrets.cache_clear()


def test_a_reader_never_prints_the_verifier_key() -> None:
    key = secrets.token_bytes(32)
    reader = Reader(object(), uuid4(), uuid4(), key, ServerSecrets({1: secrets.token_bytes(32)}))  # type: ignore[arg-type]
    for text in (repr(reader), str(reader)):
        assert repr(key) not in text and key.hex() not in text
