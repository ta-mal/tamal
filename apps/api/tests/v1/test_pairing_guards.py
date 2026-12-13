"""TM-141: what `POST /v1/devices/pair` and `.../pairing-codes/lookup` answer before the database
(contract 03 section 5.8).

- A code that is not a Tamal pairing token is `422`, with no connection opened, so it is never
  counted towards the address's limit.
- Without the server secret no device can be given a verifier key: `500` before anything is
  read or spent (#295).
- The pairing token's shape is the device token's: `tamal_pair_` + 43 base64url characters.
"""

import secrets
from collections.abc import Iterator
from contextlib import AbstractContextManager
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from v1_rig import VERIFIER

from mermia_api.main import app
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1 import pos_device
from mermia_api.v1.devices import pairing_connect
from mermia_api.v1.pos_device import new_pairing_token, pos_secrets
from mermia_api.v1.session import token_verifier
from tamal_contracts.identity import PAIRING_CODE_PREFIX, PAIRING_QR_PREFIX, PairingCode

PAIR = "/v1/devices/pair"
LOOKUP = "/v1/devices/pairing-codes/lookup"
GOOD = new_pairing_token()


def _no_database() -> AbstractContextManager[Any]:
    raise AssertionError("this request must be answered before a connection is opened")


def _secrets() -> ServerSecrets:
    return ServerSecrets({1: secrets.token_bytes(32)})


def _no_secret() -> ServerSecrets:
    raise RuntimeError("no server secret")


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[pairing_connect] = lambda: _no_database
    app.dependency_overrides[pos_secrets] = _secrets
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


def pair_body(code: str = GOOD, **extra: Any) -> dict[str, Any]:
    return {
        "code": code,
        "device_id": str(uuid4()),
        "platform": "android",
        "app_version": "1.0.0",
        "retry_secret": "r" * 43,
        **extra,
    }


def test_a_pairing_token_has_the_contract_shape_and_is_new_each_time() -> None:
    assert GOOD.startswith(PAIRING_CODE_PREFIX) and len(GOOD) == len(PAIRING_CODE_PREFIX) + 43
    assert new_pairing_token() != new_pairing_token()
    made = {
        "id": str(uuid4()),
        "code": GOOD,
        "qr_text": PAIRING_QR_PREFIX + GOOD,
        "location_id": str(uuid4()),
    }
    PairingCode.model_validate({**made, "expires_at": "2026-12-08T12:00:00Z"})


MALFORMED = [
    "123456",  # the six digits of contract v0.4
    GOOD[:-1],
    GOOD + "A",
    "tamal_device_" + GOOD.removeprefix(PAIRING_CODE_PREFIX),
    GOOD[:15] + "+" + GOOD[16:],
    "https://tamal.app/p#" + GOOD,  # the QR's text, not the code
]


@pytest.mark.parametrize("code", MALFORMED)
@pytest.mark.parametrize("path", [PAIR, LOOKUP])
def test_a_malformed_code_is_422_without_a_connection(
    client: TestClient, path: str, code: str
) -> None:
    body = pair_body(code) if path == PAIR else {"code": code}
    answer = client.post(path, json=body)
    assert answer.status_code == 422, answer.text
    error = answer.json()["error"]
    assert error["code"] == "validation_error"
    assert error["message_es"] == "Revisa los datos e intenta de nuevo."


def test_an_app_version_longer_than_a_version_is_422_without_a_connection(
    client: TestClient,
) -> None:
    answer = client.post(PAIR, json=pair_body(app_version="1." * 100))
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["details"][0]["field"] == "app_version"


@pytest.mark.parametrize("version", ["", " ", "\t"])
def test_a_blank_app_version_is_422_without_a_connection(client: TestClient, version: str) -> None:
    """The database refuses a blank `app_version`; the route answers `422` first, never `500`
    (contract 03 section 5.5, blank text)."""
    answer = client.post(PAIR, json=pair_body(app_version=version))
    assert answer.status_code == 422, answer.text
    error = answer.json()["error"]
    assert (error["code"], error["message_es"]) == (
        "validation_error",
        "Revisa los datos e intenta de nuevo.",
    )
    assert [d["field"] for d in error["details"]] == ["app_version"]


@pytest.mark.parametrize("secret", [None, "", "r" * 42, "r" * 44, "r" * 42 + "="])
def test_a_missing_or_malformed_retry_secret_is_422_without_a_connection(
    client: TestClient, secret: str | None
) -> None:
    """#321: every pairing carries the device's retry secret (32 random bytes, base64url)."""
    body = pair_body(retry_secret=secret)
    if secret is None:
        del body["retry_secret"]
    answer = client.post(PAIR, json=body)
    assert answer.status_code == 422, answer.text
    assert [d["field"] for d in answer.json()["error"]["details"]] == ["retry_secret"]


@pytest.mark.parametrize("path", [PAIR, LOOKUP])
def test_without_the_server_secret_nothing_is_read_or_spent(
    client: TestClient, path: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    del app.dependency_overrides[pos_secrets]  # the real one, reading no secret
    monkeypatch.setattr(pos_device, "server_secrets", _no_secret)
    body = pair_body() if path == PAIR else {"code": GOOD}
    answer = client.post(path, json=body)
    assert answer.status_code == 500, answer.text
    error = answer.json()["error"]
    assert error["code"] == "internal"
    assert (
        error["message_es"] == "El servidor no está listo para los dispositivos. Intenta más tarde."
    )


def test_creating_a_pairing_qr_needs_an_account(client: TestClient) -> None:
    answer = client.post(
        "/v1/devices/pairing-codes", json={"location_id": str(uuid4()), "device_name": "Caja 2"}
    )
    assert answer.status_code == 401, answer.text
    assert answer.json()["error"]["code"] == "unauthenticated"


def test_the_openapi_lists_the_three_pairing_routes(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]
    assert paths["/v1/devices/pairing-codes"]["post"]["x-permission"] == "devices.manage"
    for path in (PAIR, LOOKUP):
        assert "security" not in paths[path]["post"]  # the code is the credential
