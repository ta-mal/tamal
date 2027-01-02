"""The mock answers every endpoint with data that satisfies the contract."""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal as D
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_fixtures import tamal as fixture
from tamal_contracts import API_VERSION, pin
from tamal_contracts import pos as p
from tamal_contracts.common import ErrorResponse
from tamal_contracts.identity import (
    PAIRING_CODE_PREFIX,
    PAIRING_QR_PREFIX,
    Health,
    PairingCode,
    PairingCodeInfo,
    PairResponse,
    PinVerifier,
    StaffSession,
)
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import Permission, Role, permissions_of
from tamal_contracts.sync import (
    MAX_PUSH_BYTES,
    PosSnapshot,
    PullResponse,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResponse,
    as_json,
)
from tamal_mock_api import demo, export_openapi
from tamal_mock_api import devices as mock_devices
from tamal_mock_api.app import DEV_FLAG, app, require_development
from tamal_mock_api.devices import DEVICES
from tamal_mock_api.state import STATE
from tamal_pos_core import expected_cash_of

INVOICE = Path(__file__).parent / "cfdi/factura_a_1042.xml"
client = TestClient(app)
SPEC: dict[str, Any] = app.openapi()
OPERATIONS = [
    (method.upper(), path, op)
    for path, item in SPEC["paths"].items()
    for method, op in item.items()
]
LOC = str(demo.LOC)
JSON = {"content-type": "application/json"}
WEEK = {"start": "2026-11-23", "end": "2026-11-29"}

# One working call for every GET of the contract: (path, query).
GETS: list[tuple[str, dict[str, str]]] = [
    ("/v1/me", {}),
    ("/v1/settings", {}),
    ("/v1/locations", {}),
    (f"/v1/locations/{LOC}", {}),
    (f"/v1/locations/{LOC}/staff-today", {}),  # #1736: the owner, by default
    ("/v1/factura-requests", {}),  # #1904: the owner, by default
    (f"/v1/locations/{LOC}/tablets", {}),  # #1927: the owner, by default
    (f"/v1/locations/{LOC}/device-clocks", {}),  # TM-2153
    ("/v1/staff", {}),
    (f"/v1/staff/{demo.ANA}", {}),
    ("/v1/devices", {}),
    ("/v1/menu/categories", {}),
    (f"/v1/menu/categories/{demo.CAT_TACOS}", {}),
    ("/v1/menu/items", {"q": "taco"}),
    (f"/v1/menu/items/{demo.item_id('P001')}", {}),
    ("/v1/menu/modifier-groups", {}),
    (f"/v1/menu/modifier-groups/{demo.G_EXTRAS}", {}),
    ("/v1/floor/areas", {}),
    (f"/v1/floor/areas/{demo.AREAS[0].id}", {}),
    ("/v1/floor/tables", {}),
    (f"/v1/floor/tables/{demo.TABLES[0].id}", {}),
    ("/v1/stations", {}),
    (f"/v1/stations/{demo.KITCHEN}", {}),
    ("/v1/health", {}),
    ("/v1/pos/snapshot", {"location_id": LOC}),
    ("/v1/pos/sync/pull", {"location_id": LOC, "cursor": "0"}),
    ("/v1/orders", {}),
    ("/v1/sales/review", {"location_id": LOC}),
    ("/v1/sales/cutovers", {}),
    (f"/v1/sales/cutovers/{LOC}", {}),
    (f"/v1/orders/{demo.OPEN_ORDER.id}", {}),
    ("/v1/shifts", {}),
    (f"/v1/shifts/{demo.SHIFT}", {}),
    (f"/v1/shifts/{demo.SHIFT}/stray-payments", {}),
    ("/v1/closed-shifts", {}),
    ("/v1/storage-areas", {}),
    (f"/v1/storage-areas/{demo.AREA_BAR}", {}),
    ("/v1/ingredients", {}),
    (f"/v1/ingredients/{demo.ING['bistec']}", {}),
    (f"/v1/ingredients/{demo.ING['suadero']}/price-history", {}),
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
    ("/v1/purchase-orders", {}),
    ("/v1/purchasing/capture-usage", {}),
    ("/v1/purchasing/reorder-suggestions", {"location_id": LOC}),
    ("/v1/costing/dishes", {"location_id": LOC}),
    (f"/v1/costing/dishes/{demo.item_id('P002')}", {"location_id": LOC}),
    ("/v1/finance/expense-categories", {}),
    (f"/v1/finance/expense-categories/{demo.EXP_RENT}", {}),
    ("/v1/finance/expenses", {}),
    (f"/v1/finance/expenses/{demo.EXPENSES[0].id}", {}),
    ("/v1/finance/recurring-expenses", {}),
    (f"/v1/finance/recurring-expenses/{demo.RECURRING[0].id}", {}),
    ("/v1/finance/payroll", {}),
    (f"/v1/finance/payroll/{demo.PAYROLL[0].id}", {}),
    ("/v1/finance/income-statement", WEEK),
    ("/v1/finance/card-terminals", {}),
    ("/v1/reports/dashboard", WEEK),
    ("/v1/reports/sales", {**WEEK, "group_by": "item"}),
    ("/v1/reports/voids", {}),  # #1970
    ("/v1/reports/losses", WEEK),
    ("/v1/alerts", {}),
    (f"/v1/files/{uuid4()}", {}),
    (f"/v1/locations/{LOC}/pay-tokens", {}),
    (f"/v1/locations/{LOC}/payment-account", {}),
    (f"/v1/locations/{LOC}/qr-pay", {}),
    ("/v1/finance/sales-goals", {}),
]
# #870: the GETs that need what a test makes first (a table token, a checkout, a refund);
# test_mock_qr_guest.py and test_mock_qr_restaurant.py call each of them.
QR_GETS = {"/v1/guest/bill", "/v1/guest/checkouts/{}", "/v1/pos/qr-payments/{}/refund"}
GUEST_OPERATIONS = {"get_guest_bill", "start_guest_checkout", "get_guest_checkout"}


@pytest.mark.parametrize(("path", "query"), GETS, ids=[g[0][:60] for g in GETS])
def test_every_get_answers(path: str, query: dict[str, str]) -> None:
    response = client.get(path, params=query)
    assert response.status_code == 200, response.text


def test_a_dish_without_a_category_is_costed_and_the_category_filter_leaves_it_out() -> None:
    listed = client.get("/v1/costing/dishes", params={"location_id": LOC}).json()["items"]
    (bare,) = [d for d in listed if d["category_id"] is None]
    assert bare["cost"] is not None and bare["menu_item_id"] == str(demo.UNCATEGORIZED_DISH_ID)
    one = client.get(f"/v1/costing/dishes/{bare['menu_item_id']}", params={"location_id": LOC})
    assert one.status_code == 200 and one.json()["category_id"] is None
    cat = str(demo.ITEM[demo.item_id("P002")].category_id)
    only = client.get("/v1/costing/dishes", params={"location_id": LOC, "category_id": cat})
    assert only.json()["items"] and all(d["category_id"] == cat for d in only.json()["items"])


SHEET_GETS = {"/v1/ingredients/import/template"}  # an .xlsx: test_ingredient_import.py
ORDER_GETS = {"/v1/purchase-orders/{}"}  # one a test saves: test_mock_purchase_orders.py
# #1666: the demo shift is open, so a device gets 403; a counted one: test_mock_blind_count.py
BLIND_GETS = {"/v1/pos/shifts/{}/report"}
# #2000: the demo shift is open, so never read here; a closed one: test_mock_past_cortes_2000.py
CLOSED_GETS = {"/v1/closed-shifts/{}"}


def test_no_get_of_the_contract_is_left_untested() -> None:
    def shape(path: str) -> str:
        return "/".join(
            "{}" if len(part) == 36 and part.count("-") == 4 else part for part in path.split("/")
        )

    tested = (
        {shape(path) for path, _ in GETS}
        | QR_GETS
        | SHEET_GETS
        | BLIND_GETS
        | ORDER_GETS
        | CLOSED_GETS
    )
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
        # No login: the code is the credential, and "is the server there" needs none.
        # #870: the provider's signature is the webhook's credential.
        if op["operationId"] in (
            "pair_device",
            "look_up_pairing_code",
            "get_health",
            "receive_payment_webhook",
        ):
            assert "security" not in op
            continue
        if op["operationId"] in GUEST_OPERATIONS:  # the table's token, no person
            assert op["security"] == [{"tableToken": []}, {"payLink": []}]
            assert "x-permission" not in op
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


# What each route that takes no login may answer. Written out here from the contract, not read
# from the mock, so the test checks the mock. Section 2: "Any operation may answer" `429` and
# `503`; `401` needs a token, `403` a permission, `402` a plan limit, `404` an id in the path
# (or a code, section 5.8). `426` is never listed for these: section 2 and 5.8's error table
# do not give it to them (see the open question on pairing in the PR for #389).
_NO_LOGIN_RESPONSES = {
    # Sections 2 and 5.8: no token, permission, body or id; never plan-limited.
    "get_health": {"200", "429", "503"},
    # Section 5.8 table: `pairing_code_invalid` 404, `pairing_code_expired` 410,
    # `pairing_code_used` 409 (pairing, and a look at a code another device used), `422`.
    "look_up_pairing_code": {"200", "404", "409", "410", "422", "429", "503"},
    # Section 5.8 table: the same, and `device_id_taken` 409 (only `pair` answers it).
    "pair_device": {"201", "404", "409", "410", "422", "429", "503"},
    # Section 9 (#870): `webhook_signature_invalid` 400, an unknown provider 422; the provider
    # gets no `429` (its retries must arrive).
    "receive_payment_webhook": {"204", "400", "422", "503"},
}


def test_routes_without_a_login_list_exactly_the_contract_responses() -> None:
    """A route that takes no login must not list `401`, `402`, `403`, or what the contract
    does not give it."""
    no_login = {
        op["operationId"]: set(op["responses"]) for _, _, op in OPERATIONS if "security" not in op
    }
    assert set(no_login) == set(_NO_LOGIN_RESPONSES), "a route without a login has no entry here"
    for operation, listed in no_login.items():
        assert listed == _NO_LOGIN_RESPONSES[operation], f"{operation} lists {sorted(listed)}"
    # Every other route keeps the generic set.
    other = SPEC["paths"]["/v1/me"]["get"]["responses"]
    assert {"401", "402", "403", "404", "409", "422", "426"} <= set(other)


def test_me_follows_the_role() -> None:
    owner = client.get("/v1/me").json()
    waiter = client.get("/v1/me", headers={"Authorization": "Bearer mock-waiter"}).json()
    assert "finance.read" in owner["permissions"]
    assert waiter["permissions"] == ["catalog.read", "pos.kitchen", "pos.sell"]
    assert waiter["staff_id"] == str(demo.ANA)


def test_creates_echo_what_they_would_save() -> None:
    created = client.post(
        "/v1/menu/items",
        json={"name": "Taco de suadero", "category_id": str(demo.CAT_TACOS), "price": 3200},
    )
    assert created.status_code == 201
    assert created.json()["price"] == 3200 and created.json()["tax_rate"] == "0.16"
    patched = client.patch(f"/v1/menu/items/{demo.item_id('P001')}", json={"price": 3000})
    assert patched.json()["price"] == 3000 and patched.json()["version"] == 2
    # Put it back, so the other tests sell at the demo's price (#310 flags any other price).
    demo_price = demo.ITEM[demo.item_id("P001")].price
    client.patch(f"/v1/menu/items/{demo.item_id('P001')}", json={"price": demo_price})
    assert client.delete(f"/v1/menu/items/{demo.item_id('P001')}").status_code == 204
    group = client.patch(
        f"/v1/menu/modifier-groups/{demo.G_EXTRAS}",
        json={"options": [{"name": "Cebolla asada", "price_delta": 800}]},
    )
    # The full list: an option left out is deactivated, not dropped (contract section 6.2).
    options = group.json()["options"]
    assert [o["name"] for o in options if o["is_active"]] == ["Cebolla asada"]
    assert any(not o["is_active"] for o in options)
    STATE.groups.pop(demo.G_EXTRAS)  # the other tests sell with the demo's groups


def test_uploads_use_multipart() -> None:
    cfdi = client.post(
        "/v1/purchases/import/cfdi",
        data={"location_id": LOC},
        files={"file": ("factura.xml", INVOICE.read_bytes(), "application/xml")},
        headers={"X-Mock-Scope": "uploads"},
    )
    assert cfdi.status_code == 201 and cfdi.json()["purchase"]["status"] == "draft"
    photo = client.post(
        "/v1/purchases/import/photo",
        data={"location_id": LOC},
        files={"file": ("nota.jpg", b"\xff\xd8", "image/jpeg")},
    )
    assert photo.json()["usage"] == {"period": "2026-12", "used": 4, "cap": 30}


def test_the_day_periods_of_the_statement_add_up_to_the_total() -> None:
    body = client.get(
        "/v1/finance/income-statement",
        params={"start": "2026-12-14", "end": "2026-12-19", "granularity": "day"},
    ).json()
    assert [p["start"] for p in body["periods"]] == [f"2026-12-{d}" for d in range(14, 20)]
    assert all(p["start"] == p["end"] for p in body["periods"])
    for line in ("net_sales", "net_profit", "payroll", "expenses", "cost_of_goods", "card_fees"):
        assert sum(p["lines"][line] for p in body["periods"]) == body["total"]["lines"][line]
    assert len(body["total"]["quality"]["missing_es"]) == 2  # October's imported days are not in it


def test_the_statement_by_week_and_by_month_is_cut_by_the_range_and_adds_up() -> None:
    for granularity, starts in (
        ("week", ["2026-11-18", "2026-11-23", "2026-11-30"]),
        ("month", ["2026-11-18", "2026-12-01"]),
    ):
        body = client.get(
            "/v1/finance/income-statement",
            params={"start": "2026-11-18", "end": "2026-12-03", "granularity": granularity},
        ).json()
        assert [p["start"] for p in body["periods"]] == starts
        assert body["periods"][-1]["end"] == "2026-12-03"
        for line in ("net_sales", "net_profit", "payroll", "expenses", "card_fees"):
            assert sum(p["lines"][line] for p in body["periods"]) == body["total"]["lines"][line]


def test_the_previous_window_differs_and_matches_the_dashboards_previous() -> None:
    def total(start: str, end: str) -> dict[str, int]:
        params = {"start": start, "end": end}
        lines: dict[str, int] = client.get("/v1/finance/income-statement", params=params).json()[
            "total"
        ]["lines"]
        return lines

    now, before = total("2026-11-30", "2026-12-01"), total("2026-11-23", "2026-11-24")
    assert now["net_sales"] == 18450000
    assert before["net_sales"] != now["net_sales"]
    dashboard = client.get("/v1/reports/dashboard", params=WEEK).json()
    assert before["net_sales"] == dashboard["net_sales"]["previous"]
    assert before["cost_of_goods"] == dashboard["cost_of_goods"]["previous"]
    assert before["net_profit"] == dashboard["net_profit"]["previous"]
    assert (
        before["expenses"] >= 0
        and before["gross_profit"]
        == before["net_sales"]
        - before["cost_of_goods"]
        - before["waste_value"]
        - before["inventory_shortage"]
        and before["gross_profit"] - before["expenses"] - before["payroll"] - before["card_fees"]
        == before["net_profit"]
    )
    days = client.get(
        "/v1/finance/income-statement",
        params={"start": "2026-11-23", "end": "2026-11-24", "granularity": "day"},
    ).json()
    assert sum(p["lines"]["net_profit"] for p in days["periods"]) == before["net_profit"]


def test_the_daily_profits_of_any_current_window_add_up_to_the_dashboards() -> None:
    body = client.get(
        "/v1/finance/income-statement",
        params={"start": "2026-12-14", "end": "2026-12-19", "granularity": "day"},
    ).json()
    dashboard = client.get("/v1/reports/dashboard", params=WEEK).json()
    assert (
        sum(p["lines"]["net_profit"] for p in body["periods"]) == dashboard["net_profit"]["value"]
    )


def test_the_statement_says_since_when_there_is_data() -> None:
    # TM-2233: the demo has figures for any dates, so no comparison starts before it
    for start, end in (("2026-12-14", "2026-12-19"), ("2023-12-01", "2024-11-30")):
        body = client.get(
            "/v1/finance/income-statement", params={"start": start, "end": end}
        ).json()
        assert body["data_since"] == "2020-01-01"


def test_the_demo_adds_up() -> None:
    statement = client.get("/v1/finance/income-statement", params=WEEK).json()["total"]["lines"]
    # TM-1356: waste is a cost of sales; the dashboard's gross margin is the statement's
    assert statement["waste_value"] > 0
    assert statement["gross_profit"] == (
        statement["net_sales"]
        - statement["cost_of_goods"]
        - statement["waste_value"]
        - statement["inventory_shortage"]
    )
    # the mock's dashboard is the current window's, the demo WEEK its previous one
    home = client.get("/v1/reports/dashboard", params=WEEK).json()
    current = client.get(
        "/v1/finance/income-statement", params={"start": "2026-11-30", "end": "2026-12-01"}
    ).json()["total"]["lines"]
    assert home["net_profit"]["value"] == current["net_profit"]
    assert float(home["gross_margin_pct"]["value"]) == round(
        100 * current["gross_profit"] / current["net_sales"], 4
    )
    assert float(home["gross_margin_pct"]["previous"]) == round(
        100 * statement["gross_profit"] / statement["net_sales"], 4
    )
    assert statement["expenses"] == sum(x["amount"] for x in statement["expenses_by_category"])
    # the seed opens every day: the demo week (23-29 November, 7 of November's 30 open days)
    # charges 7/30 of the 30,000.00 rent (100000 a day) and the light by the same rule
    # (floor(650000 / 30) a day)
    assert [(x["name"], x["amount"]) for x in statement["expenses_by_category"]][:2] == [
        ("Renta", 7 * 100000),
        ("Luz, agua y gas", 7 * 21666),
    ]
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
        variance["lines"][0]["name"] == "Bistec de res"
        and variance["lines"][0]["difference_value"] == -42000  # 2 kg of bistec at $210/kg
    )


def test_the_demo_has_one_branch_with_a_whole_week_of_goals_and_one_missing_a_day() -> None:
    items = client.get("/v1/finance/sales-goals").json()["items"]
    days = [[g["weekday"] for g in w["goals"]] for w in items]
    assert items[0]["location_id"] == LOC and days == [[1, 2, 3, 4, 5, 6, 7], [1, 3, 4, 5, 6, 7]]
    one = client.get("/v1/finance/sales-goals", params={"location_id": LOC}).json()["items"]
    assert one == items[:1]
    put = client.put(
        f"/v1/finance/sales-goals/{LOC}",
        json={"goals": [{"weekday": 7, "amount": 5}, {"weekday": 1, "amount": 3}]},
    )
    assert [g["weekday"] for g in put.json()["goals"]] == [1, 7]
    twice = {"goals": [{"weekday": 1, "amount": 3}, {"weekday": 1, "amount": 4}]}
    assert client.put(f"/v1/finance/sales-goals/{LOC}", json=twice).status_code == 422
    assert (
        client.put(f"/v1/finance/sales-goals/{uuid4()}", json=twice | {"goals": []}).status_code
        == 404
    )


# The sync loop a device runs --------------------------------------------------------------------


def _line(item_key: str, qty: str, check_id: UUID, when: dt.datetime) -> p.OrderLine:
    item = demo.ITEM[demo.item_id(item_key)]
    return p.OrderLine(
        id=uuid4(),
        menu_item_id=item.id,
        name=item.name,
        qty=D(qty),
        price=item.price,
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
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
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
            lines=[_line("P001", "3", check_id, now)],
            totals=zero,
        )
    )


def _push(*orders: p.Order) -> PushResponse:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json(orders),
    )
    response = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 200, response.text
    return PushResponse.model_validate(response.json())


def test_the_snapshot_is_the_fixture_restaurant() -> None:
    """TM-124: the mock serves the same restaurant `supabase db reset` loads. (The snapshot as
    built, since other tests here edit the menu the running mock serves.)"""
    snap = demo.snapshot()
    assert snap.tenant.id == UUID(fixture.tenant_id())
    assert snap.location.id == UUID(fixture.location_id())
    assert {(m.id, m.name, m.price) for m in snap.menu_items} == {
        (UUID(fixture.menu_item_id(m.code)), m.name, fixture.menu_price(m.code))
        for m in fixture.POS_MENU
    }
    assert sorted(t.label for t in snap.tables) == sorted(
        table.label for a in fixture.AREAS for table in a.tables
    )
    assert {s.display_name for s in snap.staff} == {person.name for person in fixture.STAFF}


def test_snapshot_push_pull() -> None:
    snap = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": LOC}).json()
    )
    assert [o.folio for o in snap.open_orders if o.id == demo.OPEN_ORDER.id] == ["B-0017"]
    assert (
        snap.staff[0].pin is not None and len(snap.menu_items) == len(demo.MENU_ITEMS) + 1
    )  # #1930: and the hidden "Fuera de menú" item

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


def test_a_line_off_the_menu_price_is_stored_and_flagged_unless_the_item_is_open_price() -> None:
    """#310: a waiter rings a dish at another price than the menu's: stored, `price_changed`.
    Once the item is marked "precio abierto", the same line raises nothing."""
    order = _new_order()
    cheap = order.lines[0].model_copy(update={"price": 100})
    result = _push(compute_order(order.model_copy(update={"lines": [cheap]}))).results[0]
    assert result.outcome == PushOutcome.applied and result.flags == [p.SyncFlag.price_changed]
    item = cheap.menu_item_id
    assert client.patch(f"/v1/menu/items/{item}", json={"open_price": True}).status_code == 200
    try:
        again = _new_order()
        line = again.lines[0].model_copy(update={"price": 100})
        open_line = _push(compute_order(again.model_copy(update={"lines": [line]}))).results[0]
        assert open_line.flags == []
    finally:  # put it back, so the other tests see the demo's menu
        client.patch(f"/v1/menu/items/{item}", json={"open_price": False})


def _post_push(*orders: dict[str, Any], key: str | None = None) -> Any:
    body = {
        "device_id": str(demo.DEVICE_2),
        "location_id": str(demo.LOC),
        "sent_at": dt.datetime.now(dt.UTC).isoformat(),
        "orders": list(orders),
    }
    return client.post(
        "/v1/pos/sync/push", json=body, headers={"Idempotency-Key": key} if key else {}
    )


def test_one_bad_order_does_not_drop_the_good_one() -> None:
    cursor = client.get("/v1/pos/snapshot", params={"location_id": LOC}).json()["cursor"]
    good = _new_order()
    bad = _new_order().model_dump(mode="json")
    bad["status"] = "closed"  # a closed order without `closed_at`

    response = _post_push(good.model_dump(mode="json"), bad, key="one-bad")
    assert response.status_code == 200, response.text
    results = PushResponse.model_validate(response.json()).results
    assert [(r.id, r.outcome, r.code) for r in results] == [
        (good.id, PushOutcome.applied, None),
        (UUID(bad["id"]), PushOutcome.rejected, PushRejection.invalid),
    ]
    assert results[1].message and "closed_at" in results[1].message

    pulled = client.get("/v1/pos/sync/pull", params={"location_id": LOC, "cursor": cursor}).json()
    assert [o["id"] for o in pulled["changes"]["orders"]] == [str(good.id)]
    assert client.get(f"/v1/orders/{bad['id']}").status_code == 404

    # the same push under the same key, its keys in another order: the first answer again
    shuffled = dict(reversed(list(bad.items())))
    again = _post_push(good.model_dump(mode="json"), shuffled, key="one-bad")
    assert again.json() == response.json()
    # without a key the merge makes it harmless: the good one is unchanged, the bad one still out
    plain = PushResponse.model_validate(_post_push(good.model_dump(mode="json"), bad).json())
    assert [r.outcome for r in plain.results] == [PushOutcome.unchanged, PushOutcome.rejected]


def test_an_order_without_a_readable_id_fails_the_whole_push() -> None:
    nameless = _new_order().model_dump(mode="json")
    del nameless["id"]
    response = _post_push(_new_order().model_dump(mode="json"), nameless)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


def test_the_published_push_still_shows_whole_documents() -> None:
    push = SPEC["components"]["schemas"]["PushRequest"]["properties"]
    assert push["orders"]["items"] == {"$ref": "#/components/schemas/Order"}
    assert push["shifts"]["items"] == {"$ref": "#/components/schemas/Shift"}
    assert push["cash_movements"]["items"] == {"$ref": "#/components/schemas/CashMovement"}
    assert push["pin_sessions"]["items"] == {"$ref": "#/components/schemas/PinSession"}
    rejection = SPEC["components"]["schemas"]["PushRejection"]["enum"]
    assert "invalid" in rejection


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
    beer = _line("P048", "2", check_id, later(30))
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
    horchata = _line("P040", "1", check_id, later(60))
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
    assert stored.totals.total == beer.price * 2 + horchata.price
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


# Cursors, a device that starts in the middle of a shift, what printing needs -------------------


def _snapshot() -> PosSnapshot:
    return PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": LOC}).json()
    )


def _pull(cursor: str, limit: int | None = None) -> PullResponse:
    params: dict[str, Any] = {"location_id": LOC, "cursor": cursor}
    if limit is not None:
        params["limit"] = limit
    response = client.get("/v1/pos/sync/pull", params=params)
    assert response.status_code == 200, response.text
    return PullResponse.model_validate(response.json())


def test_a_push_gives_no_cursor_and_the_next_pull_misses_nothing() -> None:
    """A device pulled, another device changed something, then the first one pushes. If the
    push answered a cursor and the device took it, the other device's change would be skipped
    for good. It answers none: the device pulls from the cursor it holds and gets both."""
    mine = _snapshot().cursor
    theirs = _new_order()
    _push(theirs)  # another device, while this one was not looking
    own = _new_order()
    body = PushRequest(
        device_id=demo.DEVICE,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([own]),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200 and "cursor" not in answer.json()

    pulled = _pull(mine)
    assert [o.id for o in pulled.changes.orders] == [theirs.id, own.id]  # oldest change first
    # what it pushed comes back once, merged; never again
    again = _pull(pulled.cursor)
    assert again.changes.orders == [] and again.cursor == pulled.cursor


def test_a_pull_in_pages_never_skips_and_never_repeats() -> None:
    start = _snapshot().cursor
    orders = [_new_order() for _ in range(5)]
    for order in orders:
        _push(order)
    item = _snapshot().menu_items[1]
    client.patch(f"/v1/menu/items/{item.id}", json={"is_available": False})
    later = dt.datetime.now(dt.UTC) + dt.timedelta(seconds=1)
    _push(orders[0].model_copy(update={"updated_at": later}))  # the first one changes again

    seen: list[UUID] = []
    cursor, pages = start, 0
    while True:
        page = _pull(cursor, limit=2)
        seen += [o.id for o in page.changes.orders]
        seen += [m.id for m in page.changes.menu_items.upserts]
        cursor, pages = page.cursor, pages + 1
        if not page.has_more:
            break
    # Six things changed, so three pages of two. Each arrives once: also the order that
    # changed twice, which travels in the last page, where its last change is.
    assert sorted(seen) == sorted([*(o.id for o in orders), item.id]) and pages == 3
    assert orders[0].id in {o.id for o in page.changes.orders}
    nothing = _pull(cursor)
    assert nothing.changes.orders == [] and nothing.changes.menu_items.upserts == []
    assert nothing.cursor == cursor == _snapshot().cursor  # a snapshot now stands there too


def test_a_cursor_the_server_never_gave_out_asks_for_a_snapshot() -> None:
    for cursor in ("999999999", "not-a-cursor", ""):
        page = _pull(cursor)
        assert page.reset_required and not page.has_more
        assert page.changes.orders == [] and page.changes.location is None


def test_a_snapshot_carries_what_an_open_shift_is_made_of() -> None:
    """A device that pairs in the middle of a shift works out the same expected cash as the
    server, from the snapshot alone."""
    snap = _snapshot()
    shift = next(s for s in snap.open_shifts if s.id == demo.SHIFT)
    assert {m.id for m in snap.cash_movements} >= {m.id for m in demo.CASH_MOVEMENTS}
    assert demo.CLOSED_ORDER.id in {o.id for o in snap.shift_orders}
    assert all(o.status is not p.OrderStatus.open for o in snap.shift_orders)
    assert not {o.id for o in snap.shift_orders} & {o.id for o in snap.open_orders}

    orders = [*snap.open_orders, *snap.shift_orders]
    held = [*snap.open_shifts, *snap.payment_shifts]
    on_the_device = expected_cash_of(shift, orders, snap.cash_movements, shifts=held)
    report = p.ShiftReport.model_validate(client.get(f"/v1/shifts/{demo.SHIFT}").json())
    assert on_the_device == report.expected_cash
    # and it can reprint the receipt of an order paid before it arrived
    paid = next(o for o in snap.shift_orders if o.id == demo.CLOSED_ORDER.id)
    assert paid.status is p.OrderStatus.closed and len(paid.payments) == 4


def test_a_changed_location_and_changed_settings_reach_the_devices() -> None:
    snap = _snapshot()
    assert _pull(snap.cursor).changes.location is None
    header = snap.location.receipt.model_copy(update={"trade_name": "El Güero Centro"})
    changed = client.patch(
        f"/v1/locations/{demo.LOC}",
        json={"receipt": header.model_dump(mode="json"), "business_day_cutoff": "04:00:00"},
    )
    assert changed.status_code == 200, changed.text
    client.patch("/v1/settings", json={"tip_presets_pct": ["12", "18"]})

    pulled = _pull(snap.cursor)
    assert pulled.changes.location is not None and pulled.changes.settings is not None
    assert pulled.changes.location.receipt.trade_name == "El Güero Centro"
    assert pulled.changes.location.business_day_cutoff == dt.time(4)
    assert pulled.changes.settings.tip_presets_pct == [D("12"), D("18")]
    assert _pull(pulled.cursor).changes.location is None  # once
    fresh = _snapshot()
    assert fresh.location == pulled.changes.location and fresh.settings == pulled.changes.settings
    # put the demo back for the tests that follow
    client.patch(
        f"/v1/locations/{demo.LOC}",
        json={
            "receipt": snap.location.receipt.model_dump(mode="json"),
            "business_day_cutoff": "05:00:00",
        },
    )
    client.patch("/v1/settings", json={"tip_presets_pct": ["10", "15", "20"]})


def test_a_shift_report_names_the_place_and_the_people() -> None:
    report = p.ShiftReport.model_validate(client.get(f"/v1/shifts/{demo.SHIFT}").json())
    assert report.location_name == "Centro" and report.cashier_name == "Beto"
    assert report.staff_names == {demo.BETO: "Beto", demo.MARISOL: "Marisol"}
    movement = report.cash_movements[1]
    assert report.staff_names[movement.created_by] == "Beto"
    assert movement.authorized_by is not None
    assert report.staff_names[movement.authorized_by] == "Marisol"


def test_the_demo_prints_without_looking_anything_up() -> None:
    snap = _snapshot()
    assert snap.location.receipt.trade_name == "Taquería El Güero"
    assert snap.location.receipt.tax_regime == "601"
    assert snap.location.receipt.place_of_issue == "06000"
    short = {m.id: m.short_name for m in snap.menu_items}
    demo_ids = {o.id for o in demo.ORDERS}
    for order in [*snap.open_orders, *snap.shift_orders]:
        if order.id in demo_ids:
            assert all(line.short_name == short[line.menu_item_id] for line in order.lines)
        assert order.totals.gross == order.totals.total + order.totals.discount


def test_creating_a_menu_item_or_a_modifier_group_takes_an_idempotency_key() -> None:
    """Like every other create of a resource, so a retry after a timeout cannot make two."""
    by_id = {op["operationId"]: op for _, _, op in OPERATIONS}
    crud_creates = [
        op
        for method, _, op in OPERATIONS
        if method == "POST" and op["operationId"].startswith("create_")
    ]
    assert len(crud_creates) > 10
    for name in ("create_menu_item", "create_modifier_group", "create_menu_category"):
        assert any(x["name"] == "idempotency-key" for x in by_id[name]["parameters"]), name
    without = [
        op["operationId"]
        for op in crud_creates
        if not any(x["name"] == "idempotency-key" for x in op.get("parameters", []))
    ]
    # A code is single-use by itself; a pay link's retry just makes a newer link, which ends the
    # earlier one (one live link per check, TM-905).
    assert without == ["create_pairing_code", "create_check_pay_link"]
    answer = client.post(
        "/v1/menu/modifier-groups",
        json={"name": "Salsas", "options": [{"name": "Verde"}]},
        headers={"Idempotency-Key": "k-1"},
    )
    assert answer.status_code == 201, answer.text


def test_an_idempotency_key_is_one_to_255_characters() -> None:
    """TM-150, v0.27.3: what the real API already answers; an empty or longer key is `422`."""
    body = {"name": "Salsas", "options": [{"name": "Verde"}]}
    for key, status in (("k" * 255, 201), ("k" * 256, 422), ("", 422)):
        answer = client.post(
            "/v1/menu/modifier-groups", json=body, headers={"Idempotency-Key": key}
        )
        assert answer.status_code == status, (len(key), answer.text)


# Pairing, identity on a shared device, a push that can be repeated -------------------------------


@pytest.fixture(autouse=True)
def _nobody_is_waiting() -> Iterator[None]:
    """Each test starts with no wrong pairing codes counted against it, and leaves the menu as
    it found it (the mock remembers items and categories made through the API, TM-158)."""
    DEVICES.failures.clear()
    menu, categories = dict(STATE.menu), list(STATE.new_categories)
    yield
    STATE.menu.clear()
    STATE.menu.update(menu)
    STATE.new_categories[:] = categories


def _error(response: Any) -> tuple[int, str]:
    return response.status_code, ErrorResponse.model_validate(response.json()).error.code.value


UNKNOWN = PAIRING_CODE_PREFIX + "u" * 43
"""A token of the right shape that the mock never made."""


def _new_code(location_id: str = LOC, device_name: str = "Caja 2") -> str:
    made = client.post(
        "/v1/devices/pairing-codes", json={"location_id": location_id, "device_name": device_name}
    )
    assert made.status_code == 201, made.text
    return PairingCode.model_validate(made.json()).code


RETRY_SECRET = "r" * 42 + "w"
"""The device's retry secret for one code: 32 random bytes as base64url (contract 5.8)."""


def _pair(code: str, device_id: UUID, **extra: str) -> Any:
    request = {
        "code": code,
        "device_id": str(device_id),
        "platform": "android",
        "app_version": "0.1.0",
        "retry_secret": RETRY_SECRET,
        **extra,
    }
    return client.post("/v1/devices/pair", json=request)


def _paired() -> PairResponse:
    answer = _pair(_new_code(), uuid4())
    assert answer.status_code == 201, answer.text
    return PairResponse.model_validate(answer.json())


def _as(pairing: PairResponse) -> dict[str, str]:
    return {"Authorization": f"Bearer {pairing.device_token}"}


def test_a_device_sees_what_a_code_is_for_before_it_spends_it() -> None:
    code = _new_code()
    for _ in range(2):  # looking spends nothing
        seen = client.post("/v1/devices/pairing-codes/lookup", json={"code": code})
        assert seen.status_code == 200, seen.text
        info = PairingCodeInfo.model_validate(seen.json())
        assert (info.tenant.name, info.location.id) == ("Taquería El Güero", demo.LOC)
    assert _pair(code, uuid4()).status_code == 201


def test_pairing_survives_a_lost_answer_and_a_code_pairs_one_device() -> None:
    code, device_id = _new_code(), uuid4()
    first = _pair(code, device_id)
    assert first.status_code == 201, first.text
    paired = PairResponse.model_validate(first.json())
    assert paired.device.id == device_id and paired.tenant.id == demo.TENANT.id
    assert paired.location.id == demo.LOC == paired.device.location_id
    assert len(pin.unb64(paired.verifier_key_b64)) == 32
    # the answer was lost: the device asks again, and gets the very same one
    assert _pair(code, device_id).json() == first.json()
    # the same device id without the first request's secret is not the first device (#321)
    assert _error(_pair(code, device_id, retry_secret="x" * 43)) == (409, "pairing_code_used")
    # the code is spent for everyone else
    assert _error(_pair(code, uuid4())) == (409, "pairing_code_used")
    assert _error(client.post("/v1/devices/pairing-codes/lookup", json={"code": code})) == (
        409,
        "pairing_code_used",
    )
    # every device gets its own prefix for its folios, in the contract's form
    other = _paired()
    assert other.device.folio_prefix != paired.device.folio_prefix
    assert str(device_id) in {d["id"] for d in client.get("/v1/devices").json()["items"]}


def test_a_blank_device_name_or_app_version_is_422() -> None:
    """Contract section 5.5: the models let a blank through, the database would not; the
    endpoint answers `422` (as the real one does), and a refused pairing spends nothing."""
    made = client.post("/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": " "})
    assert _error(made) == (422, "validation_error")
    assert [d["field"] for d in made.json()["error"]["details"]] == ["device_name"]
    code = _new_code()
    for version in ("", "  ", "1" * 65):  # at most 64 characters, as the real server (#323)
        refused = _pair(code, uuid4(), app_version=version)
        assert _error(refused) == (422, "validation_error")
        assert [d["field"] for d in refused.json()["error"]["details"]] == ["app_version"]
    assert _pair(code, uuid4()).status_code == 201, "the code was not spent"


def test_the_manager_gets_a_qr_for_one_named_device() -> None:
    before = dt.datetime.now(dt.UTC)
    made = client.post(
        "/v1/devices/pairing-codes", json={"location_id": LOC, "device_name": "Barra"}
    )
    assert made.status_code == 201, made.text
    code = PairingCode.model_validate(made.json())
    assert code.qr_text == PAIRING_QR_PREFIX + code.code  # the server owns the QR's text
    assert code.location_id == demo.LOC
    assert mock_devices.CODE_MINUTES == 5
    lifetime = dt.timedelta(minutes=5)
    assert before + lifetime <= code.expires_at <= dt.datetime.now(dt.UTC) + lifetime
    assert len({_new_code() for _ in range(3)} | {code.code}) == 4  # a new token per QR
    # the name is chosen on the phone; the tablet types nothing
    named = _pair(code.code, uuid4())
    assert named.status_code == 201, named.text
    assert PairResponse.model_validate(named.json()).device.name == "Barra"
    ignored = _pair(_new_code(device_name="Cocina"), uuid4(), name="Otra cosa")
    assert PairResponse.model_validate(ignored.json()).device.name == "Cocina"
    no_name = client.post("/v1/devices/pairing-codes", json={"location_id": LOC})
    assert no_name.status_code == 422


def test_a_new_qr_for_the_same_device_ends_the_earlier_unused_one() -> None:
    """#624: "Nuevo QR" because the first was shown to the wrong person. The first code is
    expired at once (410, never counted as a wrong code); a code of another name or place, and
    a code a device already used, stay as they were."""
    first = _new_code(device_name="Barra 7")
    other_name = _new_code(device_name="Barra 8")
    other_place = _new_code(str(uuid4()), device_name="Barra 7")
    spent = _new_code(device_name="Barra 7")
    device = uuid4()
    assert _pair(spent, device).status_code == 201

    second = _new_code(device_name="Barra 7")

    assert _error(_pair(first, uuid4())) == (410, "pairing_code_expired")
    look = client.post("/v1/devices/pairing-codes/lookup", json={"code": first})
    assert _error(look) == (410, "pairing_code_expired")
    assert _pair(second, uuid4()).status_code == 201, "the new one works"
    assert _pair(other_name, uuid4()).status_code == 201
    assert _pair(other_place, uuid4()).status_code == 201
    assert _pair(spent, device).status_code == 201, "a spent code answers its device as before"
    assert _error(_pair(spent, uuid4())) == (409, "pairing_code_used")


def test_a_wrong_an_expired_and_a_used_code_each_say_so() -> None:
    assert _error(_pair(UNKNOWN, uuid4())) == (404, "pairing_code_invalid")
    wrong = ErrorResponse.model_validate(_pair(UNKNOWN, uuid4()).json())
    assert wrong.error.message_es == "Ese código no es válido. Pide otro al gerente."
    assert _error(_pair(mock_devices.ALWAYS_EXPIRED, uuid4())) == (410, "pairing_code_expired")
    assert _error(_pair(mock_devices.ALWAYS_USED, uuid4())) == (409, "pairing_code_used")
    assert _error(_pair(mock_devices.ALWAYS_TAKEN, uuid4())) == (409, "device_id_taken")
    assert _pair(mock_devices.ALWAYS_PAIRS, uuid4()).status_code == 201
    # a look answers the place for every real token, `device_id_taken` included
    seen = client.post("/v1/devices/pairing-codes/lookup", json={"code": mock_devices.ALWAYS_TAKEN})
    assert seen.status_code == 200, seen.text
    readme = (Path(__file__).parents[1] / "README.md").read_text()
    assert all(f"`{fixed}`" in readme for fixed in mock_devices._FIXED)  # the app's devs copy them
    for not_a_token in ("482913", UNKNOWN[:-1], PAIRING_QR_PREFIX + UNKNOWN):
        assert _pair(not_a_token, uuid4()).status_code == 422  # the six digits of v0.4 too


def test_a_device_id_paired_elsewhere_is_told_to_make_a_new_one() -> None:
    """A tablet moved to another location without being wiped (#274): `device_id_taken`, and
    the QR is not spent, so the app makes a new id and pairs with the same token."""
    moved = _paired()
    elsewhere = _new_code(location_id=str(uuid4()))
    for _ in range(mock_devices.PAIRING_ATTEMPTS + 1):  # never counted as a wrong code
        assert _error(_pair(elsewhere, moved.device.id)) == (409, "device_id_taken")
    fresh = _pair(elsewhere, uuid4())
    assert fresh.status_code == 201, fresh.text
    # a new QR of its own place cannot take over a device that is still paired there (#321):
    # device ids are not secret, and a QR adds a device
    here = _new_code()
    taken = _pair(here, moved.device.id)
    assert _error(taken) == (409, "device_id_taken")
    assert (
        taken.json()["error"]["message_es"] == "Esta tablet ya estaba vinculada. Intenta de nuevo."
    )
    assert _pair(here, uuid4()).status_code == 201, "the code was not spent"


def test_only_unknown_tokens_count_towards_the_limit() -> None:
    """A real token that expired or was used is a person scanning an old QR, not a probe."""
    for _ in range(mock_devices.PAIRING_ATTEMPTS + 1):
        assert _error(_pair(mock_devices.ALWAYS_EXPIRED, uuid4())) == (410, "pairing_code_expired")
        assert _error(_pair(mock_devices.ALWAYS_USED, uuid4())) == (409, "pairing_code_used")
        assert _pair("482913", uuid4()).status_code == 422  # malformed: refused, not counted
    assert _pair(_new_code(), uuid4()).status_code == 201


def test_wrong_codes_are_slowed_down() -> None:
    """A token cannot be guessed; the limit bounds junk and makes probing visible."""
    for _ in range(mock_devices.PAIRING_ATTEMPTS):
        assert _error(_pair(UNKNOWN, uuid4())) == (404, "pairing_code_invalid")
    good = _new_code()
    limited = _pair(good, uuid4())
    assert _error(limited) == (429, "rate_limited")  # also the right code has to wait
    assert 0 < int(limited.headers["Retry-After"]) <= 600
    looked = client.post("/v1/devices/pairing-codes/lookup", json={"code": good})
    assert looked.status_code == 429
    # a browser shows the app that header only if the server says it may
    seen = client.get("/v1/health", headers={"Origin": "http://localhost:5173"})
    assert "retry-after" in seen.headers["access-control-expose-headers"].lower()
    DEVICES.failures.clear()
    assert _pair(good, uuid4()).status_code == 201


def test_an_un_paired_device_is_told_so() -> None:
    pairing = _paired()
    query = {"location_id": LOC, "cursor": "0"}
    assert client.get("/v1/pos/sync/pull", params=query, headers=_as(pairing)).status_code == 200
    gone = client.delete(f"/v1/devices/{pairing.device.id}")
    assert gone.status_code == 204
    for call in (
        client.get("/v1/pos/sync/pull", params=query, headers=_as(pairing)),
        client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=_as(pairing)),
    ):
        assert _error(call) == (401, "device_revoked")  # not just "unauthenticated"
    listed = {d["id"]: d for d in client.get("/v1/devices").json()["items"]}
    assert listed[str(pairing.device.id)]["revoked_at"] is not None
    assert client.delete(f"/v1/devices/{uuid4()}").status_code == 404
    # paired again with a new code, the same device works again
    again = _pair(_new_code(), pairing.device.id)
    assert again.status_code == 201
    assert client.get("/v1/pos/sync/pull", params=query, headers=_as(pairing)).status_code == 200


def test_the_server_answers_with_no_token_at_all() -> None:
    health = Health.model_validate(client.get("/v1/health").json())
    assert health.status == "ok" and health.api_version == API_VERSION  # counted (TM-1931)
    assert health.min_app_version == "0.1.0"


def _typed(pairing: PairResponse, who: UUID, digits: str) -> bytes | None:
    """What the device does when a person types a PIN: check it against the snapshot's
    verifier with the key it got at pairing. The proof key, when the PIN is right."""
    snap = PosSnapshot.model_validate(
        client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=_as(pairing)).json()
    )
    assert snap.tenant.id == demo.TENANT.id
    verifier = next(s.pin for s in snap.staff if s.id == who)
    assert verifier is not None
    return pin.check_pin(verifier, pin.unb64(pairing.verifier_key_b64), digits)


def _session(pairing: PairResponse, who: UUID, key: bytes, when: dt.datetime) -> p.PinSession:
    session_id = uuid4()
    message = pin.session_message(session_id, who, pairing.device.id, when)
    return p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=pairing.device.id,
        started_at=when,
        proof=pin.prove(key, message),
    )


def test_a_pin_is_checked_on_the_device_with_the_key_only_that_device_has() -> None:
    pairing, other = _paired(), _paired()
    assert _typed(pairing, demo.ANA, "3333") is not None
    assert _typed(pairing, demo.ANA, "3334") is None
    snap = client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=_as(pairing))
    verifier = next(s["pin"] for s in snap.json()["staff"] if s["id"] == str(demo.ANA))
    assert (verifier["algo"], verifier["digits"]) == ("pbkdf2-sha256+device-key", 4)
    # the verifier of one device is no use with the key of another, or with none
    theirs = PinVerifier.model_validate(verifier)
    assert pin.check_pin(theirs, pin.unb64(other.verifier_key_b64), "3333") is None
    assert _typed(other, demo.ANA, "3333") is not None


def test_a_pin_session_can_call_what_its_role_allows() -> None:
    """Marisol, a manager, enters with her PIN. The device shows the server the proof of that
    and gets a token for the calls outside the POS that a PIN session may make."""
    pairing = _paired()
    key = _typed(pairing, demo.MARISOL, "1111")
    assert key is not None
    session = _session(pairing, demo.MARISOL, key, dt.datetime.now(dt.UTC))
    started = client.post(
        "/v1/pos/sessions", content=session.model_dump_json(), headers=_as(pairing) | JSON
    )
    assert started.status_code == 201, started.text
    staff = StaffSession.model_validate(started.json())
    assert staff.staff_id == demo.MARISOL and staff.session_id == session.id
    assert staff.expires_at > dt.datetime.now(dt.UTC)

    me = client.get("/v1/me", headers={"Authorization": f"Bearer {staff.token}"}).json()
    assert (me["session"], me["role"], me["staff_id"]) == ("pin", "manager", str(demo.MARISOL))
    assert me["device_id"] == str(pairing.device.id) and me["user"]["name"] == "Marisol"
    assert me["permissions"] == staff.model_dump(mode="json")["permissions"]
    assert "reports.read" in me["permissions"] and "pos.void" in me["permissions"]
    # what changes who can do what, and the money of the business, need her own account
    assert not {"staff.manage", "devices.manage", "finance.read"} & set(me["permissions"])
    assert not set(SPEC["x-pin-session-excluded-permissions"]) & set(me["permissions"])
    # she may read the held sales, but clearing one needs her own account (contract 5.9)
    pin_auth = {"Authorization": f"Bearer {staff.token}"}
    listed = client.get("/v1/sales/review", headers=pin_auth).json()["items"]
    held = next(row for row in listed if row["action"] == "clear")
    assert held["can_act"] is False and held["cannot_act_es"]
    refused = client.post(
        f"/v1/sales/review/{held['order_id']}/clear",
        json={"change_seq": held["change_seq"]},
        headers=pin_auth,
    )
    assert _error(refused) == (403, "forbidden")
    # so does every stray payment of a shift (#416, v0.26)
    strays = client.get(f"/v1/shifts/{demo.SHIFT}/stray-payments", headers=pin_auth)
    assert _error(strays) == (403, "forbidden")
    # un-pairing the device ends the tokens given through it too (checked at the end)
    # asking again with the same session is fine: that is how the token is renewed
    again = client.post(
        "/v1/pos/sessions", content=session.model_dump_json(), headers=_as(pairing) | JSON
    )
    assert again.status_code == 201
    # an account session says so too
    assert client.get("/v1/me").json()["session"] == "account"
    assert client.delete(f"/v1/devices/{pairing.device.id}").status_code == 204
    assert _error(client.get("/v1/me", headers={"Authorization": f"Bearer {staff.token}"})) == (
        401,
        "device_revoked",
    )


def test_a_pin_session_nobody_typed_a_pin_for_gets_no_token() -> None:
    pairing, other = _paired(), _paired()
    now = dt.datetime.now(dt.UTC)
    key = _typed(pairing, demo.ANA, "3333")
    assert key is not None

    def refused(session: p.PinSession, device: PairResponse = pairing) -> tuple[int, str]:
        return _error(
            client.post(
                "/v1/pos/sessions", content=session.model_dump_json(), headers=_as(device) | JSON
            )
        )

    good = _session(pairing, demo.ANA, key, now)
    as_manager = good.model_copy(update={"staff_id": demo.MARISOL})
    assert refused(as_manager) == (401, "unauthenticated")  # the proof is Ana's
    assert refused(good, other) == (401, "unauthenticated")  # and of this device
    old = _session(pairing, demo.ANA, key, now - dt.timedelta(hours=1))
    assert refused(old) == (401, "session_expired")  # a first token comes with the PIN
    token = "mock-staff." + str(uuid4())
    assert _error(client.get("/v1/me", headers={"Authorization": f"Bearer {token}"})) == (
        401,
        "session_expired",
    )


def test_a_session_a_day_off_is_told_apart_from_a_proof_that_does_not_check_1798() -> None:
    """#1798 ("seguir-vendiendo"): the tablet keeps a person in only on `session_expired` for a
    first token, never on `unauthenticated`. The server checks the proof before the clock, so a
    session a day off with a proof that does not check is `unauthenticated` (the tablet locks),
    and a token never opens what the person's role may not (unchanged)."""
    pairing = _paired()
    now = dt.datetime.now(dt.UTC)
    key = _typed(pairing, demo.ANA, "3333")
    assert key is not None

    def answer(session: p.PinSession) -> Any:
        return client.post(
            "/v1/pos/sessions", content=session.model_dump_json(), headers=_as(pairing) | JSON
        )

    for hours in (-30, 30):
        skewed = _session(pairing, demo.ANA, key, now + dt.timedelta(hours=hours))
        assert _error(answer(skewed)) == (401, "session_expired")
        forged = skewed.model_copy(update={"staff_id": demo.MARISOL})
        assert _error(answer(forged)) == (401, "unauthenticated")
    right = answer(_session(pairing, demo.ANA, key, now))
    assert right.status_code == 201, right.text
    token = right.json()["token"]
    sales = client.get(
        "/v1/reports/sales",
        params={"group_by": "hour", "location_id": LOC},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert _error(sales) == (403, "forbidden")  # a waiter's session holds no `reports.read`


def test_who_did_it_is_checked_for_a_paired_device_when_its_work_arrives() -> None:
    pairing = _paired()
    key = _typed(pairing, demo.ANA, "3333")
    assert key is not None
    now = dt.datetime.now(dt.UTC)

    def push(sessions: list[p.PinSession], order: p.Order, **more: str) -> Any:
        body = PushRequest(
            device_id=pairing.device.id,
            location_id=demo.LOC,
            sent_at=dt.datetime.now(dt.UTC),
            pin_sessions=as_json(sessions),
            orders=as_json([order]),
        )
        return client.post(
            "/v1/pos/sync/push", content=body.model_dump_json(), headers=_as(pairing) | JSON | more
        )

    # Ana typed her PIN a moment before she opened the order: the session goes with the push
    session = _session(pairing, demo.ANA, key, now - dt.timedelta(seconds=30))
    proven = PushResponse.model_validate(push([session], _new_order()).json())
    assert [(r.entity.value, r.outcome, r.flags) for r in proven.results] == [
        ("pin_session", PushOutcome.applied, []),
        ("order", PushOutcome.applied, []),
    ]
    # the same work with nothing behind the name on it is stored, and flagged for a manager
    bare = PushResponse.model_validate(
        push(
            [],
            _new_order().model_copy(
                update={"opened_by": demo.MARISOL, "assigned_to": demo.MARISOL}
            ),
        ).json()
    )
    assert [(r.outcome, r.flags) for r in bare.results] == [
        (PushOutcome.applied, [p.SyncFlag.identity_unverified])
    ]
    # the demo device (no token) is taken at its word
    assert _push(_new_order()).results[0].flags == []


def test_a_push_without_a_token_may_only_name_a_demo_device() -> None:
    pairing = _paired()
    key = _typed(pairing, demo.ANA, "3333")
    assert key is not None
    session = _session(pairing, demo.ANA, key, dt.datetime.now(dt.UTC))

    def tokenless(device_id: UUID) -> Any:
        body = PushRequest(
            device_id=device_id,
            location_id=demo.LOC,
            sent_at=dt.datetime.now(dt.UTC),
            pin_sessions=as_json([session]),
        )
        return client.post("/v1/pos/sync/push", content=body.model_dump_json(), headers=JSON)

    assert _error(tokenless(pairing.device.id)) == (401, "unauthenticated")
    assert session.id not in STATE.pin_sessions  # nothing was planted for the paired device
    assert tokenless(demo.DEVICE).status_code == 200
    assert tokenless(demo.DEVICE_2).status_code == 200


def test_a_push_can_be_repeated_under_one_key() -> None:
    """The key stands for the documents. `sent_at` is new on every try and does not count."""
    order = _new_order()

    def push(key: str, *orders: p.Order) -> Any:
        body = PushRequest(
            device_id=demo.DEVICE_2,
            location_id=demo.LOC,
            sent_at=dt.datetime.now(dt.UTC),
            orders=as_json(orders),
        )
        return client.post(
            "/v1/pos/sync/push",
            content=body.model_dump_json(),
            headers=JSON | {"Idempotency-Key": key},
        )

    first = push("k-1", order)
    assert first.status_code == 200, first.text
    assert first.json()["results"][0]["outcome"] == "applied"
    again = push("k-1", order)  # a moment later: other bytes, the same documents
    assert again.json() == first.json()  # the first answer, not "unchanged"
    assert _error(push("k-1", _new_order())) == (409, "idempotency_conflict")
    # with another key, or with none, the merge itself makes the repeat harmless
    assert push("k-2", order).json()["results"][0]["outcome"] == "unchanged"
    assert _push(order).results[0].outcome is PushOutcome.unchanged


def test_a_push_over_the_byte_limit_is_refused_whole() -> None:
    padded = _new_order().model_copy(update={"note": "x" * 500})
    events = [
        p.OrderEvent(
            id=uuid4(),
            kind=p.OrderEventKind.precheck_printed,
            at=padded.updated_at,
            by=demo.ANA,
            device_id=demo.DEVICE_2,
            note="x" * 500,
        )
        for _ in range(1800)
    ]
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([padded.model_copy(update={"events": events})]),
    ).model_dump_json()
    assert len(body.encode()) > MAX_PUSH_BYTES == 1_048_576
    answer = client.post("/v1/pos/sync/push", content=body, headers=JSON)
    assert _error(answer) == (413, "payload_too_large")
    assert client.get(f"/v1/orders/{padded.id}").status_code == 404  # nothing was stored


def test_the_byte_limit_counts_what_is_read_not_the_header() -> None:
    """A chunked body has no Content-Length: the bytes read are what count (#276)."""
    padded = _new_order().model_copy(update={"note": "x" * 500})
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([padded]),
    ).model_dump_json()
    filler = " " * (MAX_PUSH_BYTES + 1 - len(body))  # JSON allows trailing blanks

    def chunks(text: str) -> Iterator[bytes]:
        data = text.encode()
        for start in range(0, len(data), 64 * 1024):
            yield data[start : start + 64 * 1024]

    answer = client.post("/v1/pos/sync/push", content=chunks(body + filler), headers=JSON)
    assert "content-length" not in answer.request.headers
    assert _error(answer) == (413, "payload_too_large")
    assert client.get(f"/v1/orders/{padded.id}").status_code == 404  # nothing was stored
    # a chunked push under the limit is read and merged as usual
    fits = client.post("/v1/pos/sync/push", content=chunks(body), headers=JSON)
    assert fits.status_code == 200, fits.text
    assert fits.json()["results"][0]["outcome"] == "applied"


def test_an_app_too_old_must_update_and_may_still_push_what_it_sold() -> None:
    old = {"X-Tamal-App-Version": "0.0.9"}
    query = {"location_id": LOC, "cursor": "0"}
    assert _error(client.get("/v1/pos/sync/pull", params=query, headers=old)) == (
        426,
        "upgrade_required",
    )
    assert (
        client.get("/v1/pos/snapshot", params={"location_id": LOC}, headers=old).status_code == 426
    )
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([_new_order()]),
    )
    pushed = client.post("/v1/pos/sync/push", content=body.model_dump_json(), headers=JSON | old)
    assert pushed.status_code == 200 and pushed.json()["results"][0]["outcome"] == "applied"
    current = {"X-Tamal-App-Version": "0.1.0"}
    assert client.get("/v1/pos/sync/pull", params=query, headers=current).status_code == 200


def test_a_rejected_document_carries_a_code() -> None:
    elsewhere = _new_order().model_copy(update={"location_id": uuid4()})
    result = _push(elsewhere).results[0]
    assert (result.outcome, result.code) == (PushOutcome.rejected, PushRejection.wrong_location)
    assert result.message
    assert _push(_new_order()).results[0].code is None


def test_a_device_reads_the_report_of_its_shift() -> None:
    # #1666: the demo shift is open, so its report is the office's alone (a counted shift's is
    # the same on the device: test_mock_blind_count.py)
    assert client.get(f"/v1/shifts/{demo.SHIFT}").status_code == 200
    assert client.get(f"/v1/pos/shifts/{demo.SHIFT}/report").status_code == 403
    assert client.get(f"/v1/pos/shifts/{uuid4()}/report").status_code == 404
    operation = next(op for _, _, op in OPERATIONS if op["operationId"] == "get_pos_shift_report")
    assert operation["security"] == [{"deviceAuth": []}]


def test_two_devices_change_the_same_unsent_line_and_one_line_counts() -> None:
    base = _new_order()
    tacos, check_id = base.lines[0], base.checks[0].id
    _push(base)

    def changed(qty: str, seconds: int) -> tuple[p.Order, p.OrderLine]:
        when = base.updated_at + dt.timedelta(seconds=seconds)
        new = _line("P001", qty, check_id, when).model_copy(update={"replaces_line_id": tacos.id})
        # what each device holds: its new line counts, the one it replaced does not
        old = tacos.model_copy(update={"superseded_by": new.id})
        order = compute_order(base.model_copy(update={"lines": [old, new], "updated_at": when}))
        return order, new

    a, two = changed("2", 30)
    b, five = changed("5", 60)
    assert [r.flags for r in _push(a).results] == [[]]
    assert [(r.outcome, r.flags) for r in _push(b).results] == [(PushOutcome.merged, [])]
    stored = p.Order.model_validate(client.get(f"/v1/orders/{base.id}").json())
    assert [(x.id, x.superseded_by) for x in stored.lines] == [
        (tacos.id, five.id),
        (two.id, five.id),
        (five.id, None),
    ]
    assert stored.totals.total == five.price * 5
    # nothing was voided, so the back office counts no void
    listed = client.get("/v1/orders").json()["items"]
    assert next(o for o in listed if o["id"] == str(base.id))["voided_lines"] == 0


@pytest.mark.parametrize("value", [None, "", "production", "dev", "DEVELOPMENT"])
def test_the_mock_refuses_to_start_outside_development(
    monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    if value is None:
        monkeypatch.delenv(DEV_FLAG, raising=False)
    else:
        monkeypatch.setenv(DEV_FLAG, value)
    with pytest.raises(RuntimeError, match="only in development"):
        require_development()
    with pytest.raises(RuntimeError, match="only in development"), TestClient(app):
        pass  # starting the app (its lifespan) is what refuses


def test_the_mock_starts_in_development(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(DEV_FLAG, "development")
    with TestClient(app) as started:
        assert started.get("/healthz").status_code == 200


def _listed(path: str, **params: Any) -> list[str]:
    r = client.get(path, params=params)
    assert r.status_code == 200, r.text
    return [x["id"] for x in r.json()["items"]]


def test_finance_lists_take_the_same_filters_as_the_real_api() -> None:
    """TM-632: location, range, category and active_on, with the 404 and 422 answers."""
    nov, dec = demo.EXPENSES[1], demo.EXPENSES[0]  # 2026-11-30 and 2026-12-01
    assert (nov.business_date, dec.business_date) == (dt.date(2026, 11, 30), dt.date(2026, 12, 1))
    assert _listed("/v1/finance/expenses", location_id=demo.LOC) == [
        str(e.id) for e in demo.EXPENSES
    ]
    assert _listed("/v1/finance/expenses", start="2026-12-01") == [str(dec.id)]
    assert _listed("/v1/finance/expenses", end="2026-11-30") == [str(nov.id)]
    assert _listed("/v1/finance/expenses", start="2026-12-01", end="2026-12-01") == [str(dec.id)]
    assert _listed("/v1/finance/expenses", category_id=nov.category_id) == [str(nov.id)]
    assert _listed("/v1/finance/expenses", category_id=uuid4()) == []
    assert (
        client.get("/v1/finance/expenses", params={"location_id": str(uuid4())}).status_code == 404
    )
    assert (
        client.get(
            "/v1/finance/expenses", params={"start": "2026-12-02", "end": "2026-12-01"}
        ).status_code
        == 422
    )
    # recurring: running on a day, and the location
    assert _listed("/v1/finance/recurring-expenses", active_on="2026-12-01") == [
        str(r.id) for r in demo.RECURRING
    ]
    assert _listed("/v1/finance/recurring-expenses", active_on="2025-12-31") == []
    assert (
        client.get(
            "/v1/finance/recurring-expenses", params={"location_id": str(uuid4())}
        ).status_code
        == 404
    )
    # payroll: an entry that touches the range (2026-11-23 to 2026-11-29)
    week = [str(demo.PAYROLL[0].id)]
    assert _listed("/v1/finance/payroll", start="2026-11-29", end="2026-12-05") == week
    assert _listed("/v1/finance/payroll", start="2026-11-30") == []
    assert _listed("/v1/finance/payroll", end="2026-11-22") == []
    assert (
        client.get("/v1/finance/payroll", params={"location_id": str(uuid4())}).status_code == 404
    )
    assert (
        client.get(
            "/v1/finance/payroll", params={"start": "2026-12-02", "end": "2026-12-01"}
        ).status_code
        == 422
    )


def test_demo_dashboard_best_and_worst_dishes_are_ranked_by_margin() -> None:
    """TM-1112: top 5 highest margin first (the pastor leads), bottom 5 lowest first."""
    d = demo.dashboard()
    top, bottom = [i.margin or 0 for i in d.top_items], [i.margin or 0 for i in d.bottom_items]
    assert d.top_items[0].name.startswith("Tacos al pastor")
    assert (len(top), len(bottom)) == (5, 5)
    assert top == sorted(top, reverse=True) and bottom == sorted(bottom)
    assert min(top) > max(bottom)


def test_the_food_cost_target_is_per_category_with_a_dish_override() -> None:
    """#1236: demo targets Bebidas 20, Tacos 30, Especialidades 38, Postres 25 and the Alambre de
    res its own 40; a PATCH of a category or a dish moves the costs, and null falls back."""
    cats = {c["name"]: c for c in client.get("/v1/menu/categories").json()["items"]}
    assert {n: cats[n]["target_food_cost_pct"] for n in ("Bebidas", "Tacos", "Especialidades")} == {
        "Bebidas": "20",
        "Tacos": "30",
        "Especialidades": "38",
    }
    assert cats["Postres"]["target_food_cost_pct"] == "25"

    def costs() -> dict[str, tuple[str, str]]:
        rows = client.get("/v1/costing/dishes", params={"location_id": LOC}).json()["items"]
        return {r["name"]: (r["target_food_cost_pct"], r["target_source"]) for r in rows}

    got = costs()
    assert got["Alambre de res"] == ("40", "dish")
    assert got["Alambre de pollo"] == ("38", "category")
    assert got["Agua de jamaica"] == ("20", "category")
    assert got["Platillo del día"][1] == "restaurant"  # no category
    bebidas = cats["Bebidas"]["id"]
    try:
        done = client.patch(f"/v1/menu/categories/{bebidas}", json={"target_food_cost_pct": None})
        assert done.status_code == 200 and done.json()["target_food_cost_pct"] is None
        assert costs()["Agua de jamaica"][1] == "restaurant"
        assert (
            client.patch(
                f"/v1/menu/categories/{bebidas}", json={"target_food_cost_pct": "101"}
            ).status_code
            == 422
        )
    finally:
        client.patch(f"/v1/menu/categories/{bebidas}", json={"target_food_cost_pct": "20"})
    assert costs()["Agua de jamaica"] == ("20", "category")


def test_the_demo_has_no_terminals_and_its_card_fees_are_all_at_the_general_percentage() -> None:
    lines = client.get(
        "/v1/finance/income-statement",
        params={"start": "2026-11-30", "end": "2026-12-06"},
    ).json()["total"]["lines"]
    [part] = lines["card_fees_by_terminal"]
    assert (part["terminal_id"], part["name"], part["fee"]) == (None, None, lines["card_fees"])
    assert client.get("/v1/finance/card-terminals").json()["items"] == []


def test_a_card_terminal_is_created_with_a_percentage_from_0_to_100() -> None:
    body = {"location_id": str(demo.LOC), "name": "Clip", "starts_on": "2026-12-01"}
    for pct, status in (("3.6", 201), ("101", 422), ("-1", 422)):
        r = client.post("/v1/finance/card-terminals", json=body | {"fee_pct": pct})
        assert r.status_code == status, r.text
