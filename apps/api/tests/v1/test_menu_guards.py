"""#462, #463: what the real menu item routes answer before the database: they need an account
session, and the real API describes them as the contract (and the mock) does. The answers
themselves run in tests/pos/test_menu_marks_route_db.py and test_menu_items_route_db.py."""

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
ITEMS, ITEM = "/v1/menu/items", "/v1/menu/items/{id}"
CATEGORIES, CATEGORY = "/v1/menu/categories", "/v1/menu/categories/{id}"
GROUPS, GROUP = "/v1/menu/modifier-groups", "/v1/menu/modifier-groups/{id}"
AREAS, AREA = "/v1/floor/areas", "/v1/floor/areas/{id}"
TABLES, TABLE = "/v1/floor/tables", "/v1/floor/tables/{id}"
STATIONS, STATION = "/v1/stations", "/v1/stations/{id}"
FLOOR = [
    (path, method, status, permission)
    for collection, one in ((AREAS, AREA), (TABLES, TABLE), (STATIONS, STATION))
    for path, method, status, permission in (
        (collection, "get", "200", "catalog.read"),
        (collection, "post", "201", "catalog.write"),
        (one, "get", "200", "catalog.read"),
        (one, "patch", "200", "catalog.write"),
        (one, "delete", "204", "catalog.write"),
    )
]
OPERATIONS = [
    *FLOOR,
    (GROUPS, "get", "200", "catalog.read"),
    (GROUPS, "post", "201", "catalog.write"),
    (GROUP, "get", "200", "catalog.read"),
    (GROUP, "patch", "200", "catalog.write"),
    (GROUP, "delete", "204", "catalog.write"),
    (CATEGORIES, "get", "200", "catalog.read"),
    (CATEGORIES, "post", "201", "catalog.write"),
    (CATEGORY, "get", "200", "catalog.read"),
    (CATEGORY, "patch", "200", "catalog.write"),
    (CATEGORY, "delete", "204", "catalog.write"),
    (ITEMS, "get", "200", "catalog.read"),
    (ITEMS, "post", "201", "catalog.write"),
    (ITEM, "get", "200", "catalog.read"),
    (ITEM, "patch", "200", "catalog.write"),
    (ITEM, "delete", "204", "catalog.write"),
]


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    try:
        with TestClient(app) as c_:
            yield c_
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", ITEMS),
        ("post", ITEMS),
        ("get", ITEM),
        ("patch", ITEM),
        ("delete", ITEM),
        ("get", CATEGORIES),
        ("post", CATEGORIES),
        ("get", CATEGORY),
        ("patch", CATEGORY),
        ("delete", CATEGORY),
        ("get", GROUPS),
        ("post", GROUPS),
        ("get", GROUP),
        ("patch", GROUP),
        ("delete", GROUP),
        *[(m, p) for p, m, _, _ in FLOOR],
    ],
)
def test_it_needs_an_account(client: TestClient, method: str, path: str) -> None:
    url = path.replace("{id}", str(uuid4()))
    for headers in ({}, {"Authorization": "Bearer tamal_device_" + "x" * 43}):
        answer = client.request(method.upper(), url, json={"open_price": True}, headers=headers)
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
    assert "404" in ours["paths"][path][method]["responses"]


@pytest.mark.parametrize("field", ["name", "price", "category_id", "is_available", "open_price"])
def test_a_null_on_a_field_that_needs_a_value_is_refused(field: str) -> None:
    with pytest.raises(ApiError) as refused:
        menu._null_fields(c.MenuItemUpdate.model_validate({field: None}))
    assert refused.value.status == 422
    assert [d.field for d in refused.value.body.details] == [field]


@pytest.mark.parametrize("field", ["short_name", "sku", "station_id", "tax_rate"])
def test_a_null_clears_the_fields_that_may_be_empty(field: str) -> None:
    menu._null_fields(c.MenuItemUpdate.model_validate({field: None, "location_id": None}))


def test_every_role_that_writes_the_catalog_may_read_costing() -> None:
    """A modifier group PATCH rewrites an option's effects, which only `costing.read` sees."""
    from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission

    for role, perms in ROLE_PERMISSIONS.items():
        if Permission.catalog_write in perms:
            assert Permission.costing_read in perms, role
