"""TM-176: what the orders and shifts routes answer before the database, and that the real API
describes them as the contract does (`packages/api-contracts/openapi/tamal.v1.json`): the same
query parameters, the same answer model, the same permission and the same kind of token."""

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from v1_rig import VERIFIER

from mermia_api.main import app
from mermia_api.v1.pos_device import pos_connection
from mermia_api.v1.session import token_verifier

CONTRACT = Path(__file__).parents[4] / "packages/api-contracts/openapi/tamal.v1.json"
ROUTES = [
    "/v1/orders",
    "/v1/orders/{id}",
    "/v1/shifts",
    "/v1/shifts/{id}",
    "/v1/shifts/{id}/stray-payments",
    "/v1/pos/shifts/{id}/report",
]


def _no_database() -> Iterator[object]:
    raise AssertionError("this request must be answered before a connection is opened")
    yield  # pragma: no cover


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    app.dependency_overrides[pos_connection] = _no_database
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


def _described(operation: dict[str, Any]) -> tuple[Any, ...]:
    return (
        sorted((p["name"], p["in"], p.get("required", False)) for p in operation["parameters"]),
        operation["responses"]["200"]["content"]["application/json"]["schema"],
        operation.get("x-permission"),
        operation.get("security"),
    )


@pytest.mark.parametrize("path", ROUTES)
def test_the_real_api_describes_the_route_as_the_contract(client: TestClient, path: str) -> None:
    ours = client.get("/openapi.json").json()["paths"][path]["get"]
    theirs = json.loads(CONTRACT.read_text())["paths"][path]["get"]
    assert _described(ours) == _described(theirs)


@pytest.mark.parametrize(
    "path",
    ["/v1/orders", f"/v1/orders/{uuid4()}", "/v1/shifts", f"/v1/shifts/{uuid4()}/stray-payments"],
)
def test_the_back_office_needs_an_account(client: TestClient, path: str) -> None:
    for headers in ({}, {"Authorization": "Bearer tamal_device_" + "x" * 43}):
        answer = client.get(path, headers=headers)
        assert answer.status_code == 401, answer.text
        assert answer.json()["error"]["code"] == "unauthenticated"


def test_the_device_report_needs_a_device_token(client: TestClient) -> None:
    for headers in ({}, {"Authorization": "Bearer not-a-device-token"}):
        answer = client.get(f"/v1/pos/shifts/{uuid4()}/report", headers=headers)
        assert answer.status_code == 401, answer.text
