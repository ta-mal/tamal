"""TM-161: what `GET /v1/pos/snapshot` and `GET /v1/pos/sync/pull` answer before the database:
no token, an app below the minimum version."""

import secrets
from collections.abc import Iterator
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1.pos_device import pos_connection, pos_secrets
from tamal_contracts import MIN_APP_VERSION

LOCATION = str(uuid4())
SNAPSHOT = f"/v1/pos/snapshot?location_id={LOCATION}"
PULL = f"/v1/pos/sync/pull?location_id={LOCATION}&cursor=c1.0.00000000"


def _no_database() -> Iterator[object]:
    raise AssertionError("this request must be answered before a connection is opened")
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


def code(response: object, status: int) -> str:
    assert response.status_code == status, response.text  # type: ignore[attr-defined]
    body = response.json()["error"]  # type: ignore[attr-defined]
    assert body["message_es"] and body["request_id"]
    return str(body["code"])


@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
def test_no_token_is_unauthenticated(client: TestClient, path: str) -> None:
    assert code(client.get(path), 401) == "unauthenticated"


@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
def test_an_app_below_the_minimum_version_is_426(client: TestClient, path: str) -> None:
    old = {"X-Tamal-App-Version": "0.0.1", "Authorization": "Bearer x"}
    assert code(client.get(path, headers=old), 426) == "upgrade_required"


@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
def test_a_current_app_passes_the_version_check(client: TestClient, path: str) -> None:
    assert code(client.get(path, headers={"X-Tamal-App-Version": MIN_APP_VERSION}), 401)


def test_the_openapi_names_the_device_scheme(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]
    for path in ("/v1/pos/snapshot", "/v1/pos/sync/pull"):
        assert paths[path]["get"]["security"] == [{"deviceAuth": []}], path
