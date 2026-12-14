"""TM-159: what `GET /v1/devices` and `DELETE /v1/devices/{id}` answer before the database
(contract 03 sections 2 and 5.8): both need an account session, and the OpenAPI file names the
permission each needs (`devices.manage`) and the list's page of devices."""

from collections.abc import Iterator
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from v1_rig import VERIFIER

from mermia_api.main import app
from mermia_api.v1.session import token_verifier


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("method", ["get", "delete", "patch"])
def test_listing_un_pairing_and_renaming_need_an_account(client: TestClient, method: str) -> None:
    path = "/v1/devices" if method == "get" else f"/v1/devices/{uuid4()}"
    answer = client.request(
        method.upper(), path, json={"name": "Barra"} if method == "patch" else None
    )
    assert answer.status_code == 401, answer.text
    assert answer.json()["error"]["code"] == "unauthenticated"


def test_a_device_token_is_not_an_account(client: TestClient) -> None:
    answer = client.delete(
        f"/v1/devices/{uuid4()}", headers={"Authorization": "Bearer tamal_device_" + "x" * 43}
    )
    assert answer.status_code == 401, answer.text


def test_the_openapi_lists_both_routes_with_their_permission(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]
    listing = paths["/v1/devices"]["get"]
    assert listing["x-permission"] == "devices.manage"
    assert {p["name"] for p in listing["parameters"]} == {
        "location_id",
        "active",
        "limit",
        "cursor",
    }
    schema = listing["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert schema.endswith("Page_Device_")
    removal = paths["/v1/devices/{id}"]["delete"]
    assert removal["x-permission"] == "devices.manage"
    assert "204" in removal["responses"] and "404" in removal["responses"]
    renaming = paths["/v1/devices/{id}"]["patch"]
    assert renaming["x-permission"] == "devices.manage"
    assert {"200", "404", "503"} <= set(renaming["responses"])
