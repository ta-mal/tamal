"""#564 (proposed, contract v0.27.0): the storeroom's money, the stock ledger and recipes are
costing data, as the database has them since TM-562 (#565). The routes that list movements,
recipes or a count's variance need `costing.read`; the kitchen's quantity views stay, and their
money fields are null (a production batch's `consumed`, ledger rows, is `[]`) for a caller
without `costing.read`."""

import datetime as dt
import re
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.identity import PairResponse, StaffSession
from tamal_contracts.permissions import (
    PIN_SESSION_EXCLUDED_PERMISSIONS,
    Permission,
    Role,
    permissions_of,
    pin_session_permissions,
)
from tamal_contracts.sync import PosSnapshot
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
SPEC: dict[str, Any] = app.openapi()
LOC = str(demo.LOC)
AT_LOC = {"location_id": LOC}

# The money of the storeroom, by field name, in the answers the kitchen may still read.
COST_FIELDS = frozenset(
    {
        "unit_cost",
        "value",
        "current_cost",
        "cost",
        "cost_per_yield_unit",
        "difference_value",
        "expected_value",
        "counted_value",
        "over_tolerance_value",
    }
)

# What the kitchen keeps (contract section 3, "Inventory"): stock on hand, counts, waste,
# production quantities, and what an ingredient is.
KITCHEN_READS: list[tuple[str, str, dict[str, str]]] = [
    ("/v1/ingredients", "/v1/ingredients", {}),
    ("/v1/ingredients/{id}", f"/v1/ingredients/{demo.INGREDIENTS[0].id}", {}),
    ("/v1/inventory/stock", "/v1/inventory/stock", AT_LOC),
    ("/v1/inventory/waste", "/v1/inventory/waste", AT_LOC),
    ("/v1/inventory/production", "/v1/inventory/production", AT_LOC),
    ("/v1/inventory/counts", "/v1/inventory/counts", AT_LOC),
    ("/v1/inventory/counts/{id}", f"/v1/inventory/counts/{demo.COUNT_ID}", {}),
    ("/v1/storage-areas", "/v1/storage-areas", {}),
]


def _as(role: Role | None) -> dict[str, str]:
    """`None` is a call with no token: the mock answers it as the owner."""
    return {} if role is None else {"Authorization": f"Bearer mock-{role.value}"}


def _costs(body: Any) -> list[Any]:
    """Every cost the answer carries, wherever it is nested; a batch's `consumed` rows too."""
    found: list[Any] = []
    if isinstance(body, dict):
        for key, value in body.items():
            money = key in COST_FIELDS and value is not None
            if money or (key == "consumed" and value):
                found.append((key, value))
            else:
                found += _costs(value)
    elif isinstance(body, list):
        for item in body:
            found += _costs(item)
    return found


def _needs(method: str, path: str) -> str:
    need: str = SPEC["paths"][path][method]["x-permission"]
    return need


def _get(path: str, query: dict[str, str], role: Role | None) -> Any:
    answer = client.get(path, params=query, headers=_as(role))
    assert answer.status_code == 200, answer.text
    return answer.json()


def test_the_ledger_recipes_and_the_variance_need_costing_read() -> None:
    for path in [
        "/v1/inventory/movements",
        "/v1/recipes",
        "/v1/recipes/{id}",
        "/v1/inventory/counts/{id}/variance",
    ]:
        assert _needs("get", path) == "costing.read", path
    # the kitchen keeps its quantity views, and records waste and counts
    kitchen = {p.value for p in permissions_of(Role.kitchen)}
    for declared, _, _ in KITCHEN_READS:
        assert _needs("get", declared) in kitchen, declared
    assert _needs("post", "/v1/inventory/waste") in kitchen
    assert _needs("put", "/v1/inventory/counts/{id}/lines") in kitchen
    # the writes answer their costs: whoever may write the storeroom may read its money
    for role in Role:
        for held in (set(permissions_of(role)), set(pin_session_permissions(role))):
            if Permission.inventory_write in held:
                assert Permission.costing_read in held, role


def test_only_a_caller_with_costing_read_sees_the_storeroom_money() -> None:
    for role in [None, *Role]:
        costs = role is None or Permission.costing_read in permissions_of(role)
        for _, path, query in KITCHEN_READS:
            found = _costs(_get(path, query, role))
            if not costs:
                assert found == [], (role, path)
        if not costs:
            continue
        # the demo's money, as it is
        stock = _get("/v1/inventory/stock", AT_LOC, role)["items"][0]
        assert stock["value"] == demo.STOCK[0].value, role
        waste = _get("/v1/inventory/waste", AT_LOC, role)["items"]
        assert [w["value"] for w in waste] == [w.value for w in demo.WASTE], role
        batch = _get("/v1/inventory/production", AT_LOC, role)["items"][0]
        assert len(batch["consumed"]) == len(demo.PRODUCTION.consumed), role
        assert D(batch["unit_cost"]) == demo.PRODUCTION.unit_cost, role
        ingredient = _get(f"/v1/ingredients/{demo.INGREDIENTS[0].id}", {}, role)
        assert D(ingredient["current_cost"]) == demo.INGREDIENTS[0].current_cost, role
        count = _get("/v1/inventory/counts", AT_LOC, role)["items"][0]
        assert count["difference_value"] == demo.variance().difference_value, role


def test_the_kitchen_sees_the_quantities_without_their_cost() -> None:
    stock = _get("/v1/inventory/stock", AT_LOC, Role.kitchen)["items"][0]
    assert (stock["ingredient_id"], stock["on_hand"]) == (
        str(demo.STOCK[0].ingredient_id),
        str(demo.STOCK[0].on_hand),
    )
    assert (stock["unit_cost"], stock["value"]) == (None, None)
    batch = _get("/v1/inventory/production", AT_LOC, Role.kitchen)["items"][0]
    assert batch["produced_qty"] == str(demo.PRODUCTION.produced_qty)
    assert (batch["unit_cost"], batch["consumed"]) == (None, [])
    waste = _get("/v1/inventory/waste", AT_LOC, Role.kitchen)["items"]
    assert [(w["qty"], w["value"]) for w in waste] == [(str(w.qty), None) for w in demo.WASTE]


def _pin_token(who: UUID, digits: str) -> str:
    """Pair a tablet, type the person's PIN on it, and trade the PIN session for a token."""
    made = client.post(
        "/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": "Cocina"}
    )
    assert made.status_code == 201, made.text
    request = {
        "code": made.json()["code"],
        "device_id": str(uuid4()),
        "platform": "android",
        "app_version": "0.1.0",
        "retry_secret": "r" * 42 + "w",
    }
    paired = client.post("/v1/devices/pair", json=request)
    assert paired.status_code == 201, paired.text
    pairing = PairResponse.model_validate(paired.json())
    device = {"Authorization": f"Bearer {pairing.device_token}"}
    snap = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params=AT_LOC, headers=device).json()
    )
    verifier = next(s.pin for s in snap.staff if s.id == who)
    assert verifier is not None
    key = pin.check_pin(verifier, pin.unb64(pairing.verifier_key_b64), digits)
    assert key is not None
    session_id, when = uuid4(), dt.datetime.now(dt.UTC)
    message = pin.session_message(session_id, who, pairing.device.id, when)
    session = p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=pairing.device.id,
        started_at=when,
        proof=pin.prove(key, message),
    )
    started = client.post(
        "/v1/pos/sessions",
        content=session.model_dump_json(),
        headers=device | {"content-type": "application/json"},
    )
    assert started.status_code == 201, started.text
    return StaffSession.model_validate(started.json()).token


def test_a_pin_session_sees_no_money_whatever_its_role() -> None:
    """Chuy (kitchen) enters with his PIN on a tablet: no money. #643 (proposed): nor does
    Marisol (manager) by PIN; with her own account she does."""
    chuy = {"Authorization": f"Bearer {_pin_token(demo.CHUY, '4444')}"}
    stock = client.get("/v1/inventory/stock", params=AT_LOC, headers=chuy).json()
    assert _costs(stock) == []
    marisol = {"Authorization": f"Bearer {_pin_token(demo.MARISOL, '1111')}"}
    for _, path, query in KITCHEN_READS:
        seen = client.get(path, params=query, headers=marisol)
        assert seen.status_code == 200, (path, seen.text)
        assert _costs(seen.json()) == [], path
    assert _effects(_get("/v1/menu/modifier-groups", {}, None)), "the demo has effects"
    groups = client.get("/v1/menu/modifier-groups", headers=marisol).json()
    assert _effects(groups) == []
    stock = _get("/v1/inventory/stock", AT_LOC, Role.manager)
    assert stock["items"][0]["value"] == demo.STOCK[0].value


def test_what_needs_costing_read_answers_a_pin_session_403_as_on_the_real_api() -> None:
    """#643 (proposed): every read that needs `costing.read` (recipes, prices, the ledger, dish
    costs) answers `403 forbidden` to a PIN session, as the real API does, and `GET /v1/me` does
    not list it. A read needing another excluded permission (`GET /v1/staff`) is `403` too."""
    marisol = {"Authorization": f"Bearer {_pin_token(demo.MARISOL, '1111')}"}
    me = client.get("/v1/me", headers=marisol).json()
    assert me["session"] == "pin" and "costing.read" not in me["permissions"]
    costing = [p for p, ops in SPEC["paths"].items() if _reads(ops) == "costing.read"]
    assert {"/v1/recipes", "/v1/inventory/movements"} <= set(costing), costing
    excluded = [
        p
        for p, ops in SPEC["paths"].items()
        if _reads(ops) in {x.value for x in PIN_SESSION_EXCLUDED_PERMISSIONS}
    ]
    assert "/v1/staff" in excluded
    for path in excluded:
        url = re.sub(r"\{[^}]+\}", str(uuid4()), path)
        refused = client.get(url, params=AT_LOC, headers=marisol)
        assert (refused.status_code, refused.json()["error"]["code"]) == (403, "forbidden"), path
    for path in costing:  # the account still reads them
        if "{" not in path:
            assert client.get(path, params=AT_LOC, headers=_as(Role.manager)).status_code == 200


def test_a_pin_session_gets_no_cost_alert() -> None:
    """#643 (review): alerts need `alerts.read`, which a PIN session keeps, but a price increase,
    a count's variance or a dish's food cost are costing data: a PIN session gets only the
    alerts without money (`low_stock`); the manager's account gets them all."""
    marisol = {"Authorization": f"Bearer {_pin_token(demo.MARISOL, '1111')}"}
    seen = client.get("/v1/alerts", headers=marisol)
    assert seen.status_code == 200, seen.text
    # #1998: a drawer's difference is shift money (`reports.read`), not costing data, so other
    # tests' cortes in this shared mock may add one
    cash = {"cash_difference"}
    assert {a["kind"] for a in seen.json()["items"]} - cash == {"low_stock"}
    account = _get("/v1/alerts", {}, Role.manager)
    assert {a["kind"] for a in account["items"]} - cash == {
        "low_stock", "price_increase", "inventory_variance", "margin_breach"}  # fmt: skip


def test_a_pin_session_reads_no_purchase_and_the_account_does() -> None:
    """#648 (proposed): Marisol (manager) by PIN gets `403` on every read that needs
    `purchasing.read` (purchases carry unit prices); with her own account she reads them."""
    marisol = {"Authorization": f"Bearer {_pin_token(demo.MARISOL, '1111')}"}
    me = client.get("/v1/me", headers=marisol).json()
    assert me["session"] == "pin" and "purchasing.read" not in me["permissions"]
    reads = [p for p, ops in SPEC["paths"].items() if _reads(ops) == "purchasing.read"]
    assert "/v1/purchases" in reads, reads
    for path in reads:
        url = re.sub(r"\{[^}]+\}", str(uuid4()), path)
        refused = client.get(url, params=AT_LOC, headers=marisol)
        assert (refused.status_code, refused.json()["error"]["code"]) == (403, "forbidden"), path
        if "{" not in path:
            read = client.get(path, params=AT_LOC, headers=_as(Role.manager))
            assert read.status_code == 200, (path, read.text)


def test_the_snapshot_lists_what_a_pin_session_holds() -> None:
    """#648 (proposed): the people on a tablet are in by PIN, so the snapshot lists each with
    what a PIN session of their role holds; every POS permission stays."""
    for person in demo.POS_STAFF:
        assert person.permissions == pin_session_permissions(person.role), person.role
        pos = {q for q in permissions_of(person.role) if q.value.startswith("pos.")}
        assert pos <= set(person.permissions), person.role
    manager = next(s for s in demo.POS_STAFF if s.role is Role.manager)
    assert not {Permission.costing_read, Permission.purchasing_read} & set(manager.permissions)


def _reads(ops: dict[str, Any]) -> str | None:
    """The permission an operation's `GET` needs, if it has one."""
    need: str | None = ops.get("get", {}).get("x-permission")
    return need


def test_a_pin_session_reads_and_its_writes_are_refused_as_on_the_real_api() -> None:
    """#593: as the real API (contract 5.7), a PIN session token is taken on `GET` only outside
    `/v1/pos/*`; any write answers `403 forbidden`, and its list names no back-office write."""
    chuy = {"Authorization": f"Bearer {_pin_token(demo.CHUY, '4444')}"}
    me = client.get("/v1/me", headers=chuy).json()
    assert set(me["permissions"]) == {
        "catalog.read",
        "inventory.read",
        "inventory.count",
        "pos.kitchen",
        "pos.sold_out",  # #1664: the cook marks a dish agotado from Cocina
    }
    counts = client.get("/v1/inventory/counts", params=AT_LOC, headers=chuy)
    assert counts.status_code == 200  # `inventory.count` stays for the counts' reads
    waste = {
        "location_id": LOC,
        "subject_kind": "ingredient",
        "subject_id": str(demo.INGREDIENTS[0].id),
        "qty": "1",
        "unit": "kg",
        "reason_code": "spoiled",
    }
    in_a_browser = chuy | {"Origin": "http://localhost:5173"}
    refused = client.post("/v1/inventory/waste", json=waste, headers=in_a_browser)
    assert (refused.status_code, refused.json()["error"]["code"]) == (403, "forbidden")
    assert refused.headers["access-control-allow-origin"] == "*"  # a browser app can read it
    assert client.get("/v1/inventory/stock", params=AT_LOC, headers=chuy).status_code == 200
    marisol = {"Authorization": f"Bearer {_pin_token(demo.MARISOL, '1111')}"}
    item = f"/v1/menu/items/{demo.MENU_ITEMS[0].id}"
    edit = client.patch(item, json={"name": "Taco"}, headers=marisol)
    assert (edit.status_code, edit.json()["error"]["code"]) == (403, "forbidden")
    assert client.post(
        "/v1/inventory/waste", json=waste, headers=_as(Role.kitchen)
    ).status_code == (201)


def test_waste_recorded_at_the_register_comes_back_without_its_cost() -> None:
    body = {
        "location_id": LOC,
        "subject_kind": "ingredient",
        "subject_id": str(demo.INGREDIENTS[0].id),
        "qty": "1",
        "unit": "kg",
        "reason_code": "spoiled",
    }
    cashier = client.post("/v1/inventory/waste", json=body, headers=_as(Role.cashier))
    assert cashier.status_code == 201, cashier.text
    assert cashier.json()["value"] is None
    manager = client.post("/v1/inventory/waste", json=body, headers=_as(Role.manager))
    cost = demo.INGREDIENTS[0].current_cost
    assert cost is not None
    assert manager.json()["value"] == cost * 1000 * 100  # a kilo, in centavos


def _effects(body: Any) -> list[Any]:
    """Every option's `ingredient_effects` in a group answer, or in a page of them."""
    groups = body.get("items", [body])
    return [e for g in groups for o in g["options"] for e in o["ingredient_effects"]]


def test_recipe_quantities_of_modifier_options_need_costing_read() -> None:
    """#569: as the real API since TM-555, a role without `costing.read` gets `[]`."""
    demo_effects = [
        e for g in demo.MODIFIER_GROUPS for o in g.options for e in o.ingredient_effects
    ]
    assert demo_effects, "the demo must carry recipe quantities for this test to mean anything"
    one = f"/v1/menu/modifier-groups/{demo.G_EXTRAS}"
    for role in [None, *Role]:
        if role is not None and Permission.catalog_read not in permissions_of(role):
            continue
        costs = role is None or Permission.costing_read in permissions_of(role)
        listed = _effects(_get("/v1/menu/modifier-groups", {}, role))
        read = _effects(_get(one, {}, role))
        if costs:
            assert len(listed) == len(demo_effects), role
            assert read, role
        else:
            assert (listed, read) == ([], []), role
    # the rest of the option stays for the waiter
    group = _get(one, {}, Role.waiter)
    extras = next(g for g in demo.MODIFIER_GROUPS if g.id == demo.G_EXTRAS)
    assert [o["name"] for o in group["options"]] == [o.name for o in extras.options]
