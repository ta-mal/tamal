"""TM-176: what the orders and shifts routes answer before the database, and that the real API
describes them as the contract does (`packages/api-contracts/openapi/tamal.v1.json`): the same
query parameters, the same answer model, the same permission and the same kind of token."""

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from v1_rig import VERIFIER

from mermia_api.main import app
from mermia_api.v1.errors import ApiError
from mermia_api.v1.orders_shifts import list_stray_payments
from mermia_api.v1.pos_device import pos_connection
from mermia_api.v1.session import Caller, Session, token_verifier
from tamal_contracts.identity import SessionKind
from tamal_contracts.permissions import Role

CONTRACT = Path(__file__).parents[4] / "packages/api-contracts/openapi/tamal.v1.json"
ROUTES = [
    "/v1/orders",
    "/v1/orders/{id}",
    "/v1/shifts",
    "/v1/shifts/{id}",
    "/v1/shifts/{id}/stray-payments",
    "/v1/pos/shifts/{id}/report",
    "/v1/closed-shifts",  # #2000: "Cortes anteriores"
    "/v1/closed-shifts/{id}",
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
    [
        "/v1/orders",
        f"/v1/orders/{uuid4()}",
        "/v1/shifts",
        f"/v1/shifts/{uuid4()}/stray-payments",
        "/v1/closed-shifts",
        f"/v1/closed-shifts/{uuid4()}",
    ],
)
def test_the_back_office_needs_an_account(client: TestClient, path: str) -> None:
    for headers in ({}, {"Authorization": "Bearer tamal_device_" + "x" * 43}):
        answer = client.get(path, headers=headers)
        assert answer.status_code == 401, answer.text
        assert answer.json()["error"]["code"] == "unauthenticated"


class _NoDatabase:
    def execute(self, *_: object) -> None:
        raise AssertionError("a refused caller must not reach the database")


@pytest.mark.parametrize("role", [Role.owner, Role.admin, Role.manager])
def test_a_pin_session_never_lists_the_stray_payments(role: Role) -> None:
    """#416: `sales.review` is never a PIN session's (`PIN_SESSION_EXCLUDED_PERMISSIONS`). Today
    only account tokens reach this route; the route refuses a PIN session itself, so a manager
    who typed a PIN on a tablet is refused once PIN tokens reach the back office too."""
    caller = Caller(
        user_id=uuid4(), user_name="Lupe", user_email=None, tenant_id=uuid4(), tenant_name="T",
        role=role, all_locations=True, location_ids=(), session=SessionKind.pin,
    )  # fmt: skip
    session = Session(caller=caller, conn=cast(Any, _NoDatabase()), request_id="r")
    with pytest.raises(ApiError) as refused:
        list_stray_payments(uuid4(), session)
    assert (refused.value.status, refused.value.body.code) == (403, "forbidden")


def test_the_device_report_needs_a_device_token(client: TestClient) -> None:
    for headers in ({}, {"Authorization": "Bearer not-a-device-token"}):
        answer = client.get(f"/v1/pos/shifts/{uuid4()}/report", headers=headers)
        assert answer.status_code == 401, answer.text
