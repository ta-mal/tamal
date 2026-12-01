"""The mock answers every endpoint with data that satisfies the contract."""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.common import ErrorResponse
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import Permission, Role, permissions_of
from tamal_contracts.sync import PosSnapshot, PullResponse, PushOutcome, PushRequest, PushResponse
from tamal_mock_api import demo, export_openapi
from tamal_mock_api.app import app

client = TestClient(app)
SPEC: dict[str, Any] = app.openapi()
OPERATIONS = [
    (method.upper(), path, op)
    for path, item in SPEC["paths"].items()
    for method, op in item.items()
]
LOC = str(demo.LOC)
WEEK = {"start": "2026-11-23", "end": "2026-11-29"}

# One working call for every GET of the contract: (path, query).
GETS: list[tuple[str, dict[str, str]]] = [
    ("/v1/me", {}),
    ("/v1/settings", {}),
    ("/v1/locations", {}),
    (f"/v1/locations/{LOC}", {}),
    ("/v1/staff", {}),
    (f"/v1/staff/{demo.ANA}", {}),
    ("/v1/devices", {}),
    ("/v1/menu/categories", {}),
    (f"/v1/menu/categories/{demo.CAT_TACOS}", {}),
    ("/v1/menu/items", {"q": "taco"}),
    (f"/v1/menu/items/{demo.item_id('pastor')}", {}),
    ("/v1/menu/modifier-groups", {}),
    (f"/v1/menu/modifier-groups/{demo.G_EXTRAS}", {}),
    ("/v1/floor/areas", {}),
    (f"/v1/floor/areas/{demo.AREAS[0].id}", {}),
    ("/v1/floor/tables", {}),
    (f"/v1/floor/tables/{demo.TABLES[0].id}", {}),
    ("/v1/stations", {}),
    (f"/v1/stations/{demo.KITCHEN}", {}),
    ("/v1/pos/snapshot", {"location_id": LOC}),
    ("/v1/pos/sync/pull", {"location_id": LOC, "cursor": "0"}),
    ("/v1/orders", {}),
    (f"/v1/orders/{demo.OPEN_ORDER.id}", {}),
    ("/v1/shifts", {}),
    (f"/v1/shifts/{demo.SHIFT}", {}),
    ("/v1/storage-areas", {}),
    (f"/v1/storage-areas/{demo.AREA_BAR}", {}),
    ("/v1/ingredients", {}),
    (f"/v1/ingredients/{demo.ING['asada']}", {}),
    (f"/v1/ingredients/{demo.ING['asada']}/price-history", {}),
    ("/v1/recipes", {}),
    (f"/v1/recipes/{demo.RECIPES[0].id}", {}),
    ("/v1/inventory/stock", {"location_id": LOC}),
    ("/v1/inventory/movements", {"location_id": LOC}),
    ("/v1/inventory/production", {"location_id": LOC}),
    ("/v1/inventory/waste", {"location_id": LOC}),
    ("/v1/inventory/counts", {"location_id": LOC}),
    (f"/v1/inventory/counts/{demo.COUNT_ID}", {}),
    (f"/v1/inventory/counts/{demo.COUNT_ID}/variance", {}),
    ("/v1/suppliers", {}),
    (f"/v1/suppliers/{demo.SUP_MEAT}", {}),
    ("/v1/purchases", {}),
    (f"/v1/purchases/{demo.PURCHASES[0].id}", {}),
    ("/v1/purchasing/capture-usage", {}),
    ("/v1/purchasing/reorder-suggestions", {"location_id": LOC}),
    ("/v1/costing/dishes", {"location_id": LOC}),
    (f"/v1/costing/dishes/{demo.item_id('asada')}", {"location_id": LOC}),
    ("/v1/finance/expense-categories", {}),
    (f"/v1/finance/expense-categories/{demo.EXP_RENT}", {}),
    ("/v1/finance/expenses", {}),
    (f"/v1/finance/expenses/{demo.EXPENSES[0].id}", {}),
    ("/v1/finance/recurring-expenses", {}),
    (f"/v1/finance/recurring-expenses/{demo.RECURRING[0].id}", {}),
    ("/v1/finance/payroll", {}),
    (f"/v1/finance/payroll/{demo.PAYROLL[0].id}", {}),
    ("/v1/finance/income-statement", WEEK),
    ("/v1/reports/dashboard", WEEK),
    ("/v1/reports/sales", {**WEEK, "group_by": "item"}),
    ("/v1/alerts", {}),
    (f"/v1/files/{uuid4()}", {}),
]


@pytest.mark.parametrize(("path", "query"), GETS, ids=[g[0][:60] for g in GETS])
def test_every_get_answers(path: str, query: dict[str, str]) -> None:
    response = client.get(path, params=query)
    assert response.status_code == 200, response.text


def test_no_get_of_the_contract_is_left_untested() -> None:
    def shape(path: str) -> str:
        return "/".join(
            "{}" if len(part) == 36 and part.count("-") == 4 else part for part in path.split("/")
        )

    tested = {shape(path) for path, _ in GETS}
    declared = {
        "/".join("{}" if part.startswith("{") else part for part in path.split("/"))
        for method, path, _ in OPERATIONS
        if method == "GET"
    }
    assert declared - tested == set()


def test_the_openapi_file_is_current() -> None:
    assert export_openapi.main(["--check"]) == 0, (
        "run: uv run python -m tamal_mock_api.export_openapi"
    )


def test_operation_ids_are_unique_and_readable() -> None:
    ids = [op["operationId"] for _, _, op in OPERATIONS]
    assert len(ids) == len(set(ids))
    assert all(i.islower() and " " not in i for i in ids)


def test_every_operation_says_who_may_call_it() -> None:
    allowed = {p.value for p in Permission}
    open_to_any_login = {"get_me", "upload_file", "get_file"}
    for _, path, op in OPERATIONS:
        if op["operationId"] == "pair_device":
            assert "security" not in op
            continue
        scheme = "deviceAuth" if path.startswith("/v1/pos/") else "userAuth"
        assert op["security"] == [{scheme: []}], path
        if scheme == "userAuth" and op["operationId"] not in open_to_any_login:
            assert op["x-permission"] in allowed, path


def test_the_role_table_travels_with_the_contract() -> None:
    # The TypeScript client is generated from the file alone (packages/api-client).
    table = SPEC["x-role-permissions"]
    assert set(table) == {role.value for role in Role}
    for role in Role:
        assert table[role.value] == [p.value for p in permissions_of(role)]


def test_money_is_never_a_float_in_the_contract() -> None:
    for name, schema in SPEC["components"]["schemas"].items():
        for prop, definition in schema.get("properties", {}).items():
            kinds = {definition.get("type")} | {x.get("type") for x in definition.get("anyOf", [])}
            assert "number" not in kinds, (
                f"{name}.{prop} is a JSON number: use centavos or a decimal string"
            )


def test_errors_share_one_body() -> None:
    missing = client.get(f"/v1/orders/{uuid4()}")
    assert missing.status_code == 404
    assert ErrorResponse.model_validate(missing.json()).error.code == "not_found"
    invalid = client.post("/v1/finance/expenses", json={"amount": 12.5})
    assert invalid.status_code == 422
    body = ErrorResponse.model_validate(invalid.json())
    assert body.error.code == "validation_error" and body.error.details
    assert "HTTPValidationError" not in SPEC["components"]["schemas"]


def test_me_follows_the_role() -> None:
    owner = client.get("/v1/me").json()
    waiter = client.get("/v1/me", headers={"Authorization": "Bearer mock-waiter"}).json()
    assert "finance.read" in owner["permissions"]
    assert waiter["permissions"] == ["catalog.read", "pos.sell"]
    assert waiter["staff_id"] == str(demo.ANA)


def test_creates_echo_what_they_would_save() -> None:
    created = client.post(
        "/v1/menu/items",
        json={"name": "Taco de suadero", "category_id": str(demo.CAT_TACOS), "price": 3200},
    )
    assert created.status_code == 201
    assert created.json()["price"] == 3200 and created.json()["tax_rate"] == "0.16"
    patched = client.patch(f"/v1/menu/items/{demo.item_id('pastor')}", json={"price": 3000})
    assert patched.json()["price"] == 3000 and patched.json()["version"] == 2
    assert client.delete(f"/v1/menu/items/{demo.item_id('pastor')}").status_code == 204
    group = client.patch(
        f"/v1/menu/modifier-groups/{demo.G_EXTRAS}",
        json={"options": [{"name": "Cebolla asada", "price_delta": 800}]},
    )
    assert [o["name"] for o in group.json()["options"]] == ["Cebolla asada"]


def test_uploads_use_multipart() -> None:
    cfdi = client.post(
        "/v1/purchases/import/cfdi",
        data={"location_id": LOC},
        files={"file": ("factura.xml", b"<cfdi/>", "application/xml")},
    )
    assert cfdi.status_code == 201 and cfdi.json()["purchase"]["status"] == "draft"
    photo = client.post(
        "/v1/purchases/import/photo",
        data={"location_id": LOC},
        files={"file": ("nota.jpg", b"\xff\xd8", "image/jpeg")},
    )
    assert photo.json()["usage"] == {"period": "2026-12", "used": 4, "cap": 30}


def test_the_demo_adds_up() -> None:
    statement = client.get("/v1/finance/income-statement", params=WEEK).json()["total"]["lines"]
    assert statement["gross_profit"] == statement["net_sales"] - statement["cost_of_goods"]
    assert statement["expenses"] == sum(x["amount"] for x in statement["expenses_by_category"])
    assert statement["net_profit"] == (
        statement["gross_profit"]
        - statement["expenses"]
        - statement["payroll"]
        - statement["card_fees"]
    )
    closed = client.get(f"/v1/orders/{demo.CLOSED_ORDER.id}").json()
    assert [c["totals"]["total"] for c in closed["checks"]] == [33334, 33333, 33333]
    assert closed["totals"] | {"due": 0, "paid": 100000, "total": 100000} == closed["totals"]
    report = client.get(f"/v1/shifts/{demo.SHIFT}").json()
    assert report["expected_cash"] == 150000 + (33334 + 5000) + 20000 - 350000 + 315000
    variance = client.get(f"/v1/inventory/counts/{demo.COUNT_ID}/variance").json()
    assert (
        variance["lines"][0]["name"] == "Carne asada"
        and variance["lines"][0]["difference_value"] == -33600
    )


# The sync loop a device runs --------------------------------------------------------------------


def _line(item_key: str, qty: str, check_id: UUID, when: dt.datetime) -> p.OrderLine:
    item = demo.ITEM[demo.item_id(item_key)]
    return p.OrderLine(
        id=uuid4(),
        menu_item_id=item.id,
        name=item.name,
        qty=D(qty),
        unit_price=item.price,
        tax_rate=item.tax_rate,
        check_id=check_id,
        created_at=when,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )


def _new_order() -> p.Order:
    check_id = uuid4()
    now = dt.datetime.now(dt.UTC)
    zero = p.Totals(subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="C-0001",
            channel=p.OrderChannel.counter,
            status=p.OrderStatus.open,
            opened_at=now,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=zero)],
            lines=[_line("pastor", "3", check_id, now)],
            totals=zero,
        )
    )


def _push(*orders: p.Order) -> PushResponse:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=list(orders),
    )
    response = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 200, response.text
    return PushResponse.model_validate(response.json())


def test_snapshot_push_pull() -> None:
    snap = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": LOC}).json()
    )
    assert [o.folio for o in snap.open_orders if o.id == demo.OPEN_ORDER.id] == ["B-0017"]
    assert snap.staff[0].pin is not None and len(snap.menu_items) == 7

    order = _new_order()
    first = _push(order)
    assert [(r.outcome, r.flags) for r in first.results] == [(PushOutcome.applied, [])]
    assert [r.outcome for r in _push(order).results] == [PushOutcome.unchanged]  # safe to repeat

    pulled = PullResponse.model_validate(
        client.get("/v1/pos/sync/pull", params={"location_id": LOC, "cursor": snap.cursor}).json()
    )
    assert [o.id for o in pulled.changes.orders] == [order.id]
    again = client.get(
        "/v1/pos/sync/pull", params={"location_id": LOC, "cursor": pulled.cursor}
    ).json()
    assert again["changes"]["orders"] == []
    fresh = client.get("/v1/pos/snapshot", params={"location_id": LOC}).json()
    assert str(order.id) in {o["id"] for o in fresh["open_orders"]}


def test_a_changed_menu_item_reaches_the_devices() -> None:
    """A price changed in the back office shows up in the next pull, and in a new snapshot."""
    snap = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": LOC}).json()
    )
    item = snap.menu_items[0]
    changed = client.patch(f"/v1/menu/items/{item.id}", json={"price": item.price + 500})
    assert changed.status_code == 200, changed.text
    assert changed.json()["version"] == item.version + 1

    pulled = PullResponse.model_validate(
        client.get("/v1/pos/sync/pull", params={"location_id": LOC, "cursor": snap.cursor}).json()
    )
    assert [(m.id, m.price) for m in pulled.changes.menu_items.upserts] == [
        (item.id, item.price + 500)
    ]
    # Once pulled, it is not sent again; a new device gets it in its snapshot.
    again = PullResponse.model_validate(
        client.get("/v1/pos/sync/pull", params={"location_id": LOC, "cursor": pulled.cursor}).json()
    )
    assert again.changes.menu_items.upserts == []
    fresh = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": LOC}).json()
    )
    assert next(m.price for m in fresh.menu_items if m.id == item.id) == item.price + 500
    # Put it back, so the other tests see the demo's menu.
    client.patch(f"/v1/menu/items/{item.id}", json={"price": item.price})


def test_a_sale_with_wrong_totals_is_stored_and_flagged() -> None:
    order = _new_order()
    wrong = order.model_copy(
        update={"totals": order.totals.model_copy(update={"total": order.totals.total + 1})}
    )
    result = _push(wrong).results[0]
    assert result.outcome == PushOutcome.applied and result.flags == [p.SyncFlag.totals_mismatch]
    stored = client.get(f"/v1/orders/{order.id}").json()
    assert stored["totals"]["total"] == order.totals.total and stored["flags"] == [
        "totals_mismatch"
    ]


def test_two_devices_push_the_same_order() -> None:
    """Two devices work on one table while offline. The mock merges them like the real server
    (docs/tamal/03-api-contract.md section 5): nothing is lost, and what looks wrong is flagged."""
    base = _new_order()
    tacos, check_id = base.lines[0], base.checks[0].id
    _push(base)

    def later(seconds: int) -> dt.datetime:
        return base.updated_at + dt.timedelta(seconds=seconds)

    # Device A sends the tacos to the kitchen, adds a beer and seats the order at table 4.
    # The table is a fact with its own clock: A moves that clock.
    sent = tacos.model_copy(update={"sent_at": later(30)})
    beer = _line("cerveza", "2", check_id, later(30))
    a = compute_order(
        base.model_copy(
            update={
                "lines": [sent, beer],
                "table_id": demo.TABLES[3].id,
                "table_label": "4",
                "changed_at": p.OrderChangedAt(table=later(30)),
                "updated_at": later(30),
            }
        )
    )
    # Device B never saw that. For B the tacos were not sent, so the waiter takes them back
    # alone, adds a horchata and writes a note. B writes last and still holds no table.
    void = p.LineVoid(at=later(60), by=demo.ANA, reason_code="wrong_item", was_prepared=False)
    voided = tacos.model_copy(update={"void": void})
    horchata = _line("horchata", "1", check_id, later(60))
    b = compute_order(
        base.model_copy(
            update={
                "lines": [voided, horchata],
                "note": "Sin prisa",
                "changed_at": p.OrderChangedAt(note=later(60)),
                "updated_at": later(60),
            }
        )
    )

    assert [(r.outcome, r.flags) for r in _push(a).results] == [(PushOutcome.merged, [])]
    result = _push(b).results[0]
    # B's totals were right for what B knew, so that is not a mismatch. But the merged order
    # has a waiter voiding a line the kitchen already received, with nobody authorizing it.
    assert (result.outcome, result.flags) == (PushOutcome.merged, [p.SyncFlag.permission_missing])

    stored = p.Order.model_validate(client.get(f"/v1/orders/{base.id}").json())
    assert [line.id for line in stored.lines] == [tacos.id, beer.id, horchata.id]
    assert stored.lines[0].sent_at == later(30) and stored.lines[0].void == void
    # B did not undo the table it never saw, and A did not undo B's note
    assert (stored.table_label, stored.note) == ("4", "Sin prisa")
    assert stored.changed_at == p.OrderChangedAt(table=later(30), note=later(60))
    assert stored.totals.total == beer.unit_price * 2 + horchata.unit_price
    assert stored.totals == compute_order(stored).totals
    assert stored.flags == [p.SyncFlag.permission_missing]
    # A pushing its old copy again teaches the server nothing and takes nothing back.
    again = _push(a).results[0]
    assert (again.outcome, again.flags) == (PushOutcome.unchanged, [p.SyncFlag.permission_missing])
    assert client.get(f"/v1/orders/{base.id}").json() == stored.model_dump(mode="json")


def test_two_devices_charge_the_same_check() -> None:
    """Each device's totals are right for what it knew, so no amount looks wrong: the merged
    order is paid twice, and `sync_conflict` says a person has to look."""
    base = _new_order()
    _push(base)
    paid = []
    for seconds, device in ((30, demo.DEVICE), (60, demo.DEVICE_2)):
        when = base.updated_at + dt.timedelta(seconds=seconds)
        payment = p.Payment(
            id=uuid4(),
            check_id=base.checks[0].id,
            shift_id=demo.SHIFT,
            method=p.PaymentMethod.card,
            amount=base.totals.total,
            created_at=when,
            created_by=demo.BETO,
            device_id=device,
        )
        paid.append(
            compute_order(base.model_copy(update={"payments": [payment], "updated_at": when}))
        )
    assert [r.flags for r in _push(paid[0]).results] == [[]]
    assert [r.flags for r in _push(paid[1]).results] == [[p.SyncFlag.sync_conflict]]
    stored = client.get(f"/v1/orders/{base.id}").json()
    assert stored["totals"]["due"] == -base.totals.total
    assert stored["checks"][0]["status"] == "paid" and stored["flags"] == ["sync_conflict"]


def test_the_demo_documents_are_stored_as_the_merge_leaves_them() -> None:
    for order in demo.ORDERS:
        stored = p.Order.model_validate(client.get(f"/v1/orders/{order.id}").json())
        assert stored.flags == [] and stored.totals == order.totals
        assert [line.id for line in stored.lines] == [
            line.id for line in sorted(order.lines, key=lambda x: (x.created_at, x.id))
        ]
