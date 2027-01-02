"""TM-149 done-when, against the local database: `GET /v1/me` lists each role's permissions,
a waiter gets `403` on a report, and every route that declares a permission (`x-permission`)
refuses a role without it.

`perm()` only records the permission in the OpenAPI; the route checks it in its body. The walk
below is what keeps the two together: a new route that declares and forgets to check fails it.
"""

import os
import re
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from v1_rig import VERIFIER, token

from mermia_api.main import app
from mermia_api.v1.session import token_verifier
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role, permissions_of

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]


@pytest.fixture
def admin() -> Iterator[Conn]:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    with psycopg.connect(url, autocommit=True) as c:
        yield c


@pytest.fixture
def accounts(admin: Conn) -> Iterator[dict[Role, UUID]]:
    """A tenant with one member of each role, all locations: role -> Supabase account id."""
    tenant = uuid4()
    users = {role: (uuid4(), uuid4()) for role in Role}  # role -> (app_user id, auth id)
    admin.execute("insert into public.tenant (id, name) values (%s, 'Roles TM-149')", (tenant,))
    for role, (user, auth_id) in users.items():
        admin.execute(
            "insert into public.app_user (id, name, auth_user_id) values (%s, %s, %s)",
            (user, f"Prueba {role.value}", auth_id),
        )
        admin.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
            " values (%s, %s, %s, null, true)",
            (tenant, user, role.value),
        )
    try:
        yield {role: auth_id for role, (_, auth_id) in users.items()}
    finally:
        admin.execute("delete from public.membership where tenant_id = %s", (tenant,))
        admin.execute(
            "delete from public.app_user where id = any(%s)", ([u for u, _ in users.values()],)
        )
        admin.execute("delete from public.tenant where id = %s", (tenant,))


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


def _as(auth_id: UUID) -> dict[str, str]:
    return {"Authorization": f"Bearer {token(auth_id)}"}


@pytest.mark.parametrize("role", list(Role))
def test_me_lists_the_roles_permissions(
    client: TestClient, accounts: dict[Role, UUID], role: Role
) -> None:
    me = client.get("/v1/me", headers=_as(accounts[role])).json()
    assert me["role"] == role.value
    assert me["permissions"] == [p.value for p in permissions_of(role)]


def test_a_waiter_cannot_read_orders(client: TestClient, accounts: dict[Role, UUID]) -> None:
    # The issue names GET /v1/finance/income-statement, which arrives with TM-196.
    r = client.get("/v1/orders", headers=_as(accounts[Role.waiter]))
    assert r.status_code == 403, r.text
    assert r.json()["error"]["code"] == "forbidden"


# The least body each write needs to get past request validation, so the permission check is
# what answers; a new write route whose body has required fields adds itself here (its test
# answers 422 until then). Business rules may still refuse it afterwards (an invented category).
BODIES: dict[tuple[str, str], dict[str, Any]] = {
    ("POST", "/v1/devices/pairing-codes"): {"location_id": str(uuid4()), "device_name": "Caja"},
    ("PATCH", "/v1/devices/{id}"): {"name": "Caja"},
    ("PUT", "/v1/sales/cutovers/{location_id}"): {"cutover_date": "2026-12-01"},
    ("POST", "/v1/sales/review/{order_id}/clear"): {"change_seq": 1},
    ("POST", "/v1/sales/review/{order_id}/acknowledge"): {"change_seq": 1},
    # A time zone the database refuses: a holder gets 422 and writes nothing (audit rows are
    # append-only, so a write would keep this test's tenant from being deleted).
    ("POST", "/v1/locations"): {"name": "Prueba", "timezone": "Not/AZone"},
    # A parent that does not exist: a holder gets 422 and writes nothing.
    ("POST", "/v1/menu/categories"): {"name": "Postres", "parent_id": str(uuid4())},
    # A blank name (the contract only asks for one character): a holder gets 422 and writes nothing.
    ("POST", "/v1/suppliers"): {"name": " "},
    # An ingredient that does not exist: a holder gets 422 and writes nothing.
    ("POST", "/v1/menu/modifier-groups"): {
        "name": "Extras",
        "options": [
            {
                "name": "Queso",
                "ingredient_effects": [{"ingredient_id": str(uuid4()), "qty_delta": "1"}],
            }
        ],
    },
    # A location or an area that does not exist: a holder gets 404 or 422 and writes nothing.
    ("POST", "/v1/floor/areas"): {"location_id": str(uuid4()), "name": "Terraza"},
    ("POST", "/v1/floor/tables"): {"area_id": str(uuid4()), "label": "1"},
    ("POST", "/v1/stations"): {"location_id": str(uuid4()), "name": "Barra"},
    ("POST", "/v1/ingredients"): {
        "name": "Harina",
        "base_unit": "g",
        "default_supplier_id": str(uuid4()),
    },
    # Nothing to import: a holder gets 422 and writes nothing.
    ("POST", "/v1/ingredients/import"): {"location_id": str(uuid4()), "draft": {}},
    # A dish that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/recipes"): {
        "target_kind": "menu_item",
        "target_id": str(uuid4()),
        "yield_qty": "1",
        "lines": [{"ingredient_id": str(uuid4()), "qty": "1", "unit": "g"}],
    },
    # A location that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/inventory/adjustments"): {
        "location_id": str(uuid4()),
        "kind": "manual_adjustment",
        "lines": [{"ingredient_id": str(uuid4()), "qty": "1", "unit": "g"}],
    },
    # A location that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/inventory/receipts"): {
        "location_id": str(uuid4()),
        "ingredient_id": str(uuid4()),
        "qty": "1",
        "unit": "g",
        "paid": 100,
    },
    # A purchase that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/purchases/{id}/confirm"): {"lines": [{"line_id": str(uuid4())}]},
    # A location or an order that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/purchase-orders"): {
        "location_id": str(uuid4()),
        "lines": [{"ingredient_id": str(uuid4()), "qty": "1", "unit": "g"}],
    },
    ("POST", "/v1/purchase-orders/{id}/receipts"): {
        "lines": [{"line_id": str(uuid4()), "qty": "1", "unit": "g", "paid": 100}],
    },
    ("POST", "/v1/inventory/waste"): {
        "location_id": str(uuid4()),
        "subject_kind": "ingredient",
        "subject_id": str(uuid4()),
        "qty": "1",
        "unit": "g",
        "reason_code": "other",
    },
    ("POST", "/v1/inventory/quick-counts"): {
        "location_id": str(uuid4()),
        "lines": [{"ingredient_id": str(uuid4()), "entries": [{"qty": "1", "unit": "g"}]}],
    },
    # Always 409: a preparation has no stock (TM-184).
    ("POST", "/v1/inventory/production"): {
        "location_id": str(uuid4()),
        "recipe_id": str(uuid4()),
        "produced": {"qty": "1", "unit": "g"},
    },
    # A location that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/finance/expenses"): {
        "location_id": str(uuid4()),
        "category_id": str(uuid4()),
        "amount": 100,
        "payment_method": "cash",
    },
    # A location that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/finance/recurring-expenses"): {
        "location_id": str(uuid4()),
        "category_id": str(uuid4()),
        "name": "Renta",
        "amount": 100,
        "starts_on": "2026-12-01",
    },
    # A location that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/finance/payroll"): {
        "location_id": str(uuid4()),
        "period_start": "2026-12-01",
        "period_end": "2026-12-07",
        "amount": 100,
    },
    # A location that does not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/finance/card-terminals"): {
        "location_id": str(uuid4()),
        "name": "Terminal",
        "fee_pct": "3",
        "starts_on": "2026-12-01",
    },
    # A location that does not exist: a holder gets 404 and writes nothing.
    ("PUT", "/v1/finance/sales-goals/{location_id}"): {"goals": []},
    # A blank name (the contract only asks for one character): a holder gets 422 and writes nothing.
    ("POST", "/v1/finance/expense-categories"): {"name": " "},
    ("POST", "/v1/storage-areas"): {"location_id": str(uuid4()), "name": "Bodega"},
    # A location and a person that do not exist: a holder gets 404 and writes nothing.
    ("POST", "/v1/staff"): {
        "display_name": "Ana",
        "role": "cashier",
        "location_ids": [str(uuid4())],
    },
    ("PUT", "/v1/staff/{id}/pin"): {"pin": "4821"},
    ("POST", "/v1/menu/items"): {"name": "Taco", "category_id": str(uuid4()), "price": 2500},
}

# A route with required query parameters answers 422 to a request without them, before the
# permission is looked at.
PARAMS: dict[tuple[str, str], dict[str, Any]] = {
    ("GET", "/v1/finance/income-statement"): {"start": "2026-12-01", "end": "2026-12-07"},
    ("GET", "/v1/reports/dashboard"): {"start": "2026-12-01", "end": "2026-12-07"},
    ("GET", "/v1/reports/losses"): {"start": "2026-12-01", "end": "2026-12-07"},
    ("GET", "/v1/reports/sales"): {"group_by": "hour"},  # #1757
}

_OPS = [
    (method.upper(), path, op)
    for path, ops in app.openapi()["paths"].items()
    for method, op in ops.items()
]
# #1904: this one operation is a DEVICE's (`deviceAuth`): it checks the `pos.reopen` of the PIN
# session in its body, not an account's. tests/pos/test_factura_requests_db_1904.py walks its roles.
DEVICE_CHECKED = {("POST", "/v1/pos/factura-requests/{id}/done")}
DECLARED = [
    (m, p, Permission(op["x-permission"]))
    for m, p, op in _OPS
    if "x-permission" in op and (m, p) not in DEVICE_CHECKED
]


def _holders(permission: Permission) -> list[Role]:
    return [r for r in Role if permission in ROLE_PERMISSIONS[r]]


def test_only_catalog_read_is_held_by_every_role() -> None:
    """The walk cannot refuse a permission every role holds; keep that list known."""
    assert {p for _, _, p in DECLARED if len(_holders(p)) == len(Role)} == {Permission.catalog_read}


def test_every_account_route_but_me_declares_a_permission() -> None:
    """The other direction: a route that checks a permission it does not declare."""
    undeclared = {
        (m, p)
        for m, p, op in _OPS
        if {"userAuth": []} in op.get("security", []) and "x-permission" not in op
    }
    # TM-1116: a file's permission is by its purpose (`files.ACCESS`), not one per route
    assert undeclared == {("GET", "/v1/me"), ("POST", "/v1/files"), ("GET", "/v1/files/{id}")}


def _call(client: TestClient, auth_id: UUID, method: str, path: str) -> Any:
    url = re.sub(r"\{\w+\}", lambda _: str(uuid4()), path)
    body = BODIES.get((method, path), {})
    if path == "/v1/ingredients/import/read":  # a file, not JSON: a holder gets 422
        return client.post(url, headers=_as(auth_id), files={"file": b"x"})
    if path == "/v1/purchases/import/cfdi":  # not an invoice: a holder gets 422
        form = {"location_id": str(uuid4())}
        return client.post(url, headers=_as(auth_id), data=form, files={"file": b"x"})
    return client.request(
        method, url, headers=_as(auth_id), json=body, params=PARAMS.get((method, path))
    )


@pytest.mark.parametrize(("method", "path", "permission"), DECLARED, ids=str)
def test_a_declared_route_answers_by_its_permission(
    client: TestClient,
    accounts: dict[Role, UUID],
    method: str,
    path: str,
    permission: Permission,
) -> None:
    """Every role without the permission gets 403 forbidden; no role with it does, so a
    route that refuses everyone (scope, PIN rules) cannot pass for the wrong reason."""
    for role in Role:
        if role in _holders(permission):
            continue
        r = _call(client, accounts[role], method, path)
        assert r.status_code == 403, f"{role.value}: {r.status_code} {r.text}"
        assert r.json()["error"]["code"] == "forbidden", r.text
    for holder in _holders(permission):
        r = _call(client, accounts[holder], method, path)
        if holder is Role.support and path == "/v1/alerts/{id}/ack":
            assert r.status_code == 403, r.text  # #212: it reads the alerts and marks none
            continue
        assert r.status_code not in (401, 403), f"{holder.value}: {r.status_code} {r.text}"


FINANCE = [(m, p) for m, p, _ in DECLARED if p.startswith("/v1/finance")]


def test_there_are_26_finance_operations() -> None:
    """Categories, expenses, recurring expenses and payroll (5 each), the income statement and the
    sales goals (list and replace) and the card terminals (list, create and update)."""
    assert len(FINANCE) == 26 and ("GET", "/v1/finance/income-statement") in FINANCE


@pytest.mark.parametrize(("method", "path"), FINANCE, ids=str)
def test_a_waiter_gets_403_on_every_finance_operation(
    client: TestClient, accounts: dict[Role, UUID], method: str, path: str
) -> None:
    """TM-196: a waiter (pos.sell and catalog.read only) never reaches the finances."""
    assert set(permissions_of(Role.waiter)) == {
        Permission.pos_sell,
        Permission.pos_kitchen,
        Permission.catalog_read,
    }
    r = _call(client, accounts[Role.waiter], method, path)
    assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), r.text
