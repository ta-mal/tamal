"""TM-152: what the real location routes answer before the database: they need an account
session, and the real API describes them as the contract does. The answers themselves run in
test_locations_db.py."""

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from v1_rig import VERIFIER

from mermia_api.main import app
from mermia_api.v1.session import token_verifier

CONTRACT = Path(__file__).parents[4] / "packages/api-contracts/openapi/tamal.v1.json"
ALL, ONE = "/v1/locations", "/v1/locations/{id}"
OPERATIONS = [
    (ALL, "get", "200", "catalog.read"),
    (ALL, "post", "201", "settings.manage"),
    (ONE, "get", "200", "catalog.read"),
    (ONE, "patch", "200", "settings.manage"),
]


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(("path", "method", "_status", "_permission"), OPERATIONS)
def test_it_needs_an_account(
    client: TestClient, path: str, method: str, _status: str, _permission: str
) -> None:
    url = path.replace("{id}", str(uuid4()))
    body = {"name": "X", "timezone": "America/Mexico_City"}
    for headers in ({}, {"Authorization": "Bearer tamal_device_" + "x" * 43}):
        answer = client.request(method.upper(), url, json=body, headers=headers)
        assert answer.status_code == 401, (method, path, answer.text)


def _operation(spec: dict[str, Any], path: str, method: str, status: str) -> tuple[Any, ...]:
    op = spec["paths"][path][method]
    body = op.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema")
    answer = op["responses"][status].get("content", {}).get("application/json", {}).get("schema")
    return (
        sorted((p["name"].lower(), p["in"], p.get("required", False)) for p in op["parameters"]),
        body,
        answer,
        op.get("x-permission"),
        op.get("security"),
    )


@pytest.mark.parametrize(("path", "method", "status", "permission"), OPERATIONS)
def test_the_real_api_describes_the_routes_as_the_contract(
    client: TestClient, path: str, method: str, status: str, permission: str
) -> None:
    theirs = json.loads(CONTRACT.read_text())
    ours = client.get("/openapi.json").json()
    assert _operation(ours, path, method, status) == _operation(theirs, path, method, status)
    assert _operation(ours, path, method, status)[3] == permission
