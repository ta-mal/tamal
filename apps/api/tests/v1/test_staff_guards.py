"""TM-157: what the real staff routes answer before the database: they need an account session,
the real API describes them as the contract (and the mock) does, and a refused body never comes
back in the answer (a PIN included). The answers themselves run in
tests/pos/test_staff_route_db.py."""

import json
import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from v1_rig import VERIFIER

from mermia_api.main import app
from mermia_api.v1 import errors
from mermia_api.v1.session import token_verifier
from tamal_contracts import identity as i

CONTRACT = Path(__file__).parents[4] / "packages/api-contracts/openapi/tamal.v1.json"
STAFF, ONE, PIN = "/v1/staff", "/v1/staff/{id}", "/v1/staff/{id}/pin"
OPERATIONS = [
    (STAFF, "get", "200"),
    (STAFF, "post", "201"),
    (ONE, "get", "200"),
    (ONE, "patch", "200"),
    (ONE, "delete", "204"),
    (PIN, "put", "204"),
]


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    try:
        with TestClient(app) as c_:
            yield c_
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(("path", "method", "_status"), OPERATIONS)
def test_it_needs_an_account(client: TestClient, path: str, method: str, _status: str) -> None:
    url = path.replace("{id}", str(uuid4()))
    for headers in ({}, {"Authorization": "Bearer tamal_device_" + "x" * 43}):
        answer = client.request(method.upper(), url, json={"pin": "1234"}, headers=headers)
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


@pytest.mark.parametrize(("path", "method", "status"), OPERATIONS)
def test_the_real_api_describes_the_routes_as_the_contract(
    client: TestClient, path: str, method: str, status: str
) -> None:
    theirs = json.loads(CONTRACT.read_text())
    ours = client.get("/openapi.json").json()
    assert _operation(ours, path, method, status) == _operation(theirs, path, method, status)
    assert _operation(ours, path, method, status)[3] == "staff.manage"
    assert "404" in ours["paths"][path][method]["responses"]


def test_a_refused_pin_is_not_in_the_422_nor_in_the_logs(caplog: pytest.LogCaptureFixture) -> None:
    """The handler every route shares answers with `msg` and the field's place, never `input`."""
    small = FastAPI()
    errors.install(small)

    @small.put("/pin")
    def put_pin(body: i.PinSet) -> None: ...

    @small.post("/staff")
    def post_staff(body: i.StaffCreate) -> None: ...

    caplog.set_level(logging.DEBUG)
    # TODO: #1945 the random request_id in the body can hold "9877" and fail this check.
    typed = ("98x7", "9877", "98765432")
    with TestClient(small) as c:
        for method, url, body in (
            ("PUT", "/pin", {"pin": typed[0]}),
            ("PUT", "/pin", {"pin": 9877}),
            ("PUT", "/pin", {"pin": typed[2]}),
            ("POST", "/staff", {"display_name": "A", "role": "cashier", "location_ids": []}),
            ("POST", "/staff", {"display_name": "A", "role": "cashier", "pin": typed[0]}),
        ):
            answer = c.request(method, url, json=body)
            assert answer.status_code == 422, answer.text
            assert not any(x in answer.text for x in typed), answer.text
    assert not any(x in caplog.text for x in typed)
