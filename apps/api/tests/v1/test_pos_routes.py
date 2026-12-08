"""TM-161, TM-162: what `/v1/pos/*` answers before it reaches the database: no token, a body
over 1 MiB, a missing server secret, an app below the minimum version."""

import json
import os
import secrets
from collections.abc import Iterator
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.server_secret import ServerSecrets, server_secrets
from mermia_api.v1.errors import unavailable
from mermia_api.v1.pos_device import new_device_token, pos_connection, pos_secrets
from tamal_contracts.sync import MAX_PUSH_BYTES

PUSH = "/v1/pos/sync/push"
BODY = {"device_id": str(uuid4()), "location_id": str(uuid4()), "sent_at": "2026-12-03T14:00:00Z"}
TOKEN = {"Authorization": f"Bearer {new_device_token()}"}  # well formed: the server looks it up


def _no_database() -> Iterator[object]:
    raise AssertionError("this request must be answered before a connection is opened")
    yield  # pragma: no cover


def _busy() -> Iterator[object]:
    raise unavailable(1)
    yield  # pragma: no cover


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[pos_connection] = _no_database
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


def error(response: object, status: int, code: str) -> dict[str, object]:
    assert response.status_code == status, response.text  # type: ignore[attr-defined]
    body: dict[str, object] = response.json()["error"]  # type: ignore[attr-defined]
    assert body["code"] == code
    assert body["message_es"] and body["request_id"]
    return body


def test_no_token_is_unauthenticated_before_any_database_work(client: TestClient) -> None:
    error(client.post(PUSH, json=BODY), 401, "unauthenticated")


def test_a_push_declared_over_1_mib_is_413_unread(client: TestClient) -> None:
    big = {"Content-Length": str(MAX_PUSH_BYTES + 1), **TOKEN}
    body = error(client.post(PUSH, content=b"{}", headers=big), 413, "payload_too_large")
    assert body["message_es"] == (
        "El envío es demasiado grande. Envía las órdenes en partes más pequeñas."
    )


def test_a_push_over_1_mib_is_413_on_the_bytes_read_whatever_the_header_says(
    client: TestClient,
) -> None:
    def chunks() -> Iterator[bytes]:
        for _ in range(MAX_PUSH_BYTES // 65536 + 1):
            yield b" " * 65536

    answer = client.post(PUSH, content=chunks(), headers=TOKEN)  # chunked: no length
    error(answer, 413, "payload_too_large")


def test_a_push_of_exactly_1_mib_is_read(client: TestClient) -> None:
    padded = json.dumps(BODY).encode()
    padded = padded[:-1] + b" " * (MAX_PUSH_BYTES - len(padded)) + b"}"
    assert len(padded) == MAX_PUSH_BYTES
    app.dependency_overrides[pos_connection] = _busy  # read whole, then on to the database
    error(client.post(PUSH, content=padded, headers=TOKEN), 503, "unavailable")


def test_without_the_server_secret_the_pos_routes_answer_500_and_read_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for name in [n for n in os.environ if n.startswith("TAMAL_SERVER_SECRET_V")]:
        monkeypatch.delenv(name)
    server_secrets.cache_clear()
    app.dependency_overrides[pos_connection] = _no_database
    try:
        with TestClient(app) as c:
            error(c.post(PUSH, json=BODY, headers=TOKEN), 500, "internal")
    finally:
        app.dependency_overrides.clear()
        server_secrets.cache_clear()


def test_the_push_is_never_426(client: TestClient) -> None:
    response = client.post(PUSH, json=BODY, headers={"X-Tamal-App-Version": "0.0.1"})
    error(response, 401, "unauthenticated")  # past the version, stopped at the token


def test_the_openapi_names_the_device_scheme_on_the_push(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]
    assert paths[PUSH]["post"]["security"] == [{"deviceAuth": []}]
