"""#462: what the real `PATCH /v1/menu/items/{id}` answers before the database: it needs an
account session, and the real API describes it as the contract (and the mock) does, with
`catalog.write`. The answers themselves run in tests/pos/test_menu_marks_route_db.py."""

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from v1_rig import VERIFIER

from mermia_api.main import app
from mermia_api.v1 import menu
from mermia_api.v1.errors import ApiError
from mermia_api.v1.session import token_verifier
from tamal_contracts import catalog as c

CONTRACT = Path(__file__).parents[4] / "packages/api-contracts/openapi/tamal.v1.json"
PATH = "/v1/menu/items/{id}"


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    try:
        with TestClient(app) as c_:
            yield c_
    finally:
        app.dependency_overrides.clear()


def test_it_needs_an_account(client: TestClient) -> None:
    answer = client.patch(f"/v1/menu/items/{uuid4()}", json={"open_price": True})
    assert answer.status_code == 401, answer.text
    assert answer.json()["error"]["code"] == "unauthenticated"


def test_a_device_token_is_not_an_account(client: TestClient) -> None:
    answer = client.patch(
        f"/v1/menu/items/{uuid4()}",
        json={"open_price": True},
        headers={"Authorization": "Bearer tamal_device_" + "x" * 43},
    )
    assert answer.status_code == 401, answer.text


def _operation(spec: dict[str, Any]) -> tuple[Any, ...]:
    op = spec["paths"][PATH]["patch"]
    body = op["requestBody"]["content"]["application/json"]["schema"]
    return (
        sorted((p["name"], p["in"], p.get("required", False)) for p in op["parameters"]),
        body,
        op["responses"]["200"]["content"]["application/json"]["schema"],
        op.get("x-permission"),
        op.get("security"),
    )


def test_the_real_api_describes_the_route_as_the_contract(client: TestClient) -> None:
    theirs = json.loads(CONTRACT.read_text())
    ours = client.get("/openapi.json").json()
    assert _operation(ours) == _operation(theirs)
    assert _operation(ours)[3] == "catalog.write"
    assert {"404", "409"} <= set(ours["paths"][PATH]["patch"]["responses"])


@pytest.mark.parametrize(
    "body",
    [{"name": "Tacos"}, {"price": 100}, {"open_price": True, "is_available": False}],
)
def test_a_field_other_than_the_marks_is_refused(body: dict[str, Any]) -> None:
    with pytest.raises(ApiError) as refused:
        menu._only_marks(c.MenuItemUpdate.model_validate(body))
    assert refused.value.status == 422
    assert refused.value.body.message_es == menu.ONLY_MARKS_ES
    assert {d.field for d in refused.value.body.details} == set(body) - set(menu.MARKS)


@pytest.mark.parametrize(
    "body", [{"open_price": True}, {"open_price": False, "version": 3, "location_id": str(uuid4())}]
)
def test_the_marks_with_a_version_and_a_location_are_taken(body: dict[str, Any]) -> None:
    menu._only_marks(c.MenuItemUpdate.model_validate(body))
