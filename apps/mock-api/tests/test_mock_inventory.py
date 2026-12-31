"""TM-184: the mock's storeroom remembers, each `X-Mock-Scope` its own."""

import datetime as dt
from decimal import Decimal
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_mock_api import demo, inventory
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
AGUACATE = next(i for i in demo.INGREDIENTS if i.name.startswith("Aguacate"))
SALSA = next(i for i in demo.INGREDIENTS if i.is_prepared)


class Room:
    """A storeroom of its own."""

    def __init__(self) -> None:
        self.headers = {"X-Mock-Scope": uuid4().hex, "Authorization": "Bearer mock-owner"}

    def call(self, method: str, path: str, status: int = 200, **kw: Any) -> Any:
        answer = client.request(method, f"/v1{path}", headers=self.headers, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def stock(self, id: object) -> Decimal:
        rows = self.call("GET", f"/inventory/stock?location_id={LOC}&limit=200")["items"]
        return next(Decimal(r["on_hand"]) for r in rows if r["ingredient_id"] == str(id))

    def ingredient(self, id: object) -> Any:
        return self.call("GET", f"/ingredients/{id}")


@pytest.fixture
def room() -> Room:
    return Room()


def _receipt(**changes: Any) -> dict[str, Any]:
    body = {"location_id": LOC, "ingredient_id": str(AGUACATE.id), "qty": "2", "unit": "kg"}
    return {**body, "paid": 23200, "includes_iva": True, **changes}


def test_goods_in_and_its_reversal(room: Room) -> None:
    was, before = room.ingredient(AGUACATE.id), room.stock(AGUACATE.id)
    made = room.call("POST", "/inventory/receipts", 201, json=_receipt())
    now = room.ingredient(AGUACATE.id)
    assert Decimal(now["current_cost"]) == Decimal("0.1")  # $232 with IVA, $200 net, 2,000 g
    assert now["buys_with_iva"] is True
    assert room.stock(AGUACATE.id) == before + 2000
    room.call("POST", f"/purchases/{made['id']}/reverse")
    assert room.ingredient(AGUACATE.id) == was
    assert room.stock(AGUACATE.id) == before
    room.call("POST", f"/purchases/{made['id']}/reverse", 409)


def test_a_gift_keeps_the_cost_and_a_retry_is_one_receipt(room: Room) -> None:
    was, before = room.ingredient(AGUACATE.id), room.stock(AGUACATE.id)
    body = _receipt(id=str(uuid4()), paid=0, includes_iva=False)
    for _ in range(2):
        room.call("POST", "/inventory/receipts", 201, json=body)
    assert room.ingredient(AGUACATE.id)["current_cost"] == was["current_cost"]
    assert room.stock(AGUACATE.id) == before + 2000


def test_wasting_a_dish_takes_out_its_ingredients(room: Room) -> None:
    dish = next(m for m in demo.ITEM.values() if m.id in demo.RECIPE_OF)
    recipe = demo.RECIPE_OF[dish.id]
    line = next(x for x in recipe.lines if x.ingredient_id != SALSA.id)
    before = room.stock(line.ingredient_id)
    body = {
        "location_id": LOC, "subject_kind": "menu_item", "subject_id": str(dish.id),
        "qty": "1", "unit": "pza", "reason_code": "dropped",
    }  # fmt: skip
    made = room.call("POST", "/inventory/waste", 201, json=body)
    assert made["subject_name"] == dish.name
    assert room.stock(line.ingredient_id) < before
    room.call("DELETE", f"/inventory/waste/{made['id']}", 204)
    assert room.stock(line.ingredient_id) == before


def test_a_count_and_its_undo(room: Room) -> None:
    before = room.stock(AGUACATE.id)
    entries = [{"qty": "1.5", "unit": "kg"}]
    body = {"location_id": LOC, "lines": [{"ingredient_id": str(AGUACATE.id), "entries": entries}]}
    made = room.call("POST", "/inventory/quick-counts", 201, json=body)
    assert room.stock(AGUACATE.id) == 1500
    room.call("DELETE", f"/inventory/counts/{made['id']}", 204)
    assert room.stock(AGUACATE.id) == before


def test_a_new_preparation_is_an_ingredient_and_its_recipe(room: Room) -> None:
    made = room.call("POST", "/ingredients", 201, json={"name": "Guacamole", "base_unit": "g"})
    lines = [{"ingredient_id": str(AGUACATE.id), "qty": "1", "unit": "kg"}]
    recipe = {
        "target_kind": "ingredient", "target_id": made["id"], "yield_qty": "800",
        "status": "confirmed", "lines": lines,
    }  # fmt: skip
    first = room.call("POST", "/recipes", 201, json=recipe)
    now = room.ingredient(made["id"])
    assert now["is_prepared"] is True
    assert Decimal(now["current_cost"]) == Decimal(first["cost_per_yield_unit"]) > 0
    again = room.call("POST", "/recipes", 201, json=recipe)  # the same day
    assert again["id"] == first["id"]
    itself = {**recipe, "lines": [{**lines[0], "ingredient_id": made["id"]}]}
    room.call("POST", "/recipes", 422, json=itself)


def test_a_dish_costs_what_its_recipe_does_now(room: Room) -> None:
    path = f"/costing/dishes?location_id={LOC}&limit=200"
    rows = room.call("GET", path)["items"]
    dish = next(r for r in rows if r["cost"])
    recipe = {
        "target_kind": "menu_item", "target_id": dish["menu_item_id"], "yield_qty": "1",
        "status": "confirmed",
        "lines": [{"ingredient_id": str(AGUACATE.id), "qty": "100", "unit": "g"}],
    }  # fmt: skip
    room.call("POST", "/recipes", 201, json=recipe)
    now = next(
        r for r in room.call("GET", path)["items"] if r["menu_item_id"] == dish["menu_item_id"]
    )
    each = 100 * 100 / AGUACATE.yield_pct * (AGUACATE.current_cost or 0)
    assert now["cost"] == round(each * 100)
    others = [r for r in rows if r["menu_item_id"] != dish["menu_item_id"]]
    assert all(r in room.call("GET", path)["items"] for r in others)


def test_the_detail_of_a_recipe_of_many_portions_is_of_one(room: Room) -> None:
    dish = next(
        r for r in room.call("GET", f"/costing/dishes?location_id={LOC}&limit=200")["items"]
        if r["cost"]
    )  # fmt: skip
    id = dish["menu_item_id"]
    recipe = {
        "target_kind": "menu_item", "target_id": id, "yield_qty": "40", "status": "confirmed",
        "lines": [{"ingredient_id": str(AGUACATE.id), "qty": "4000", "unit": "g"}],
    }  # fmt: skip
    room.call("POST", "/recipes", 201, json=recipe)
    detail = room.call("GET", f"/costing/dishes/{id}?location_id={LOC}")
    (part,) = detail["components"]
    assert part["cost"] == detail["cost"] > 0
    assert Decimal(part["share_pct"]) == 100


@pytest.mark.parametrize(("rate", "net"), [("0", 10800), ("0.08", 10000), ("0.16", 9310)])
def test_a_new_dish_is_costed_at_its_own_tax_rate_and_leaves_when_archived(
    room: Room, rate: str, net: int
) -> None:
    path = f"/costing/dishes?location_id={LOC}&limit=200"
    category = str(demo.CATEGORIES[0].id)
    body = {"name": f"Nuevo {rate}", "category_id": category, "price": 10800, "tax_rate": rate}
    id = room.call("POST", "/menu/items", 201, json=body)["id"]

    def row() -> Any:
        rows = room.call("GET", path)["items"]
        return next((r for r in rows if r["menu_item_id"] == id), None)

    assert (row()["confidence"], row()["cost"], row()["price_net"]) == ("missing", None, net)
    detail = f"/costing/dishes/{id}?location_id={LOC}"
    assert room.call("GET", detail)["recipe_id"] is None
    recipe = {
        "target_kind": "menu_item", "target_id": id, "yield_qty": "1", "status": "confirmed",
        "lines": [{"ingredient_id": str(AGUACATE.id), "qty": "100", "unit": "g"}],
    }  # fmt: skip
    room.call("POST", "/recipes", 201, json=recipe)
    now = row()
    assert now["margin"] == net - now["cost"]
    assert Decimal(now["food_cost_pct"]) == round(Decimal(now["cost"] * 100) / net, 1)
    shown = room.call("GET", detail)
    assert (shown["name"], shown["cost"]) == (body["name"], now["cost"])
    room.call("DELETE", f"/menu/items/{id}", 204)
    assert row() is None


def test_each_scope_has_its_own_storeroom(room: Room) -> None:
    room.call("POST", "/inventory/receipts", 201, json=_receipt())
    assert Room().ingredient(AGUACATE.id)["current_cost"] == "0.089"


@pytest.mark.parametrize(
    ("at", "day"),
    [
        ("2026-12-25T06:30:00+00:00", "2026-12-24"),  # 00:30 local: before the 05:00 cutoff
        ("2026-12-25T10:59:00+00:00", "2026-12-24"),
        ("2026-12-25T11:00:00+00:00", "2026-12-25"),  # the cutoff starts the new day
    ],
)
def test_goods_in_are_of_the_business_day(
    room: Room, monkeypatch: pytest.MonkeyPatch, at: str, day: str
) -> None:
    """#1495: as the real API (app.menu_business_day), and the app's "Hoy"."""
    monkeypatch.setattr(inventory, "_now", lambda: dt.datetime.fromisoformat(at))
    made = room.call("POST", "/inventory/receipts", 201, json=_receipt())
    assert made["document_date"] == day
    path = f"/inventory/movements?location_id={LOC}&ingredient_id={AGUACATE.id}&kind=purchase"
    assert room.call("GET", path)["items"][-1]["business_date"] == day


def test_the_ledger_is_filtered(room: Room) -> None:
    today = inventory.business_day(dt.datetime.now(dt.UTC))
    room.call("POST", "/inventory/receipts", 201, json=_receipt())
    path = f"/inventory/movements?location_id={LOC}&ingredient_id={AGUACATE.id}&kind=purchase"
    rows = room.call("GET", path)["items"]
    assert {r["kind"] for r in rows} == {"purchase"}
    assert rows[-1]["business_date"] == today.isoformat()
    newest = room.call("GET", f"{path}&newest_first=true&limit=1")["items"]
    assert [r["id"] for r in newest] == [rows[-1]["id"]]


def _counts(room: Room, **params: Any) -> list[Any]:
    got: list[Any] = room.call("GET", "/inventory/counts", params={"location_id": LOC, **params})[
        "items"
    ]
    return got


def test_the_counts_of_the_demo_and_what_each_found(room: Room) -> None:
    """TM-208: the planted 2 kg of bistec, and an earlier count."""
    last, before = _counts(room)
    assert last["id"] == str(demo.COUNT_ID) and before["started_at"] < last["started_at"]
    found = room.call("GET", f"/inventory/counts/{last['id']}/variance")
    wanted = demo.variance().model_dump(mode="json")
    for doc in (found, wanted):  # what is equal has no order of its own in the fixture
        doc["lines"].sort(key=lambda x: (x["difference_value"], x["name"]))
    assert found == wanted
    old = room.call("GET", f"/inventory/counts/{before['id']}/variance")
    assert [(x["name"], x["difference_value"], x["over_tolerance"]) for x in old["lines"]] == [
        ("Bistec de res", -16800, True),
        ("Queso Oaxaca", -7000, True),
        ("Tortilla de maíz", -110, False),
    ]
    assert old["difference_value"] == before["difference_value"] == -23910
    assert (
        room.call("GET", "/inventory/counts", params={"location_id": str(uuid4())})["items"] == []
    )
    assert _counts(room, status="open") == []


def test_a_new_count_has_its_own_differences_until_it_is_undone(room: Room) -> None:
    was, demos = room.stock(AGUACATE.id), _counts(room)
    room.call("POST", "/inventory/waste", 201, json={
        "location_id": LOC, "subject_kind": "ingredient", "subject_id": str(AGUACATE.id),
        "qty": "100", "unit": "g", "reason_code": "expired"})  # fmt: skip
    lines = [{"ingredient_id": str(AGUACATE.id), "entries": [{"qty": "0.5", "unit": "kg"}]}]
    made = room.call(
        "POST", "/inventory/quick-counts", 201, json={"location_id": LOC, "lines": lines}
    )
    (line,) = room.call("GET", f"/inventory/counts/{made['id']}/variance")["lines"]
    diff = 500 - (was - 100)
    assert (Decimal(line["expected_qty"]), Decimal(line["difference_qty"])) == (was - 100, diff)
    assert line["difference_value"] == int(diff * Decimal("8.9")) and line["over_tolerance"]
    assert Decimal(line["waste_qty"]) >= 100
    assert [c["id"] for c in _counts(room)] == [made["id"], *(c["id"] for c in demos)]
    room.call("DELETE", f"/inventory/counts/{made['id']}", 204)
    room.call("GET", f"/inventory/counts/{made['id']}/variance", 404)
    assert _counts(room) == demos and room.stock(AGUACATE.id) == was - 100


def test_a_new_ingredient_by_the_box_and_every_create_answers_its_key_again(room: Room) -> None:
    """TM-2068: as the real API."""

    def twice(path: str, body: dict[str, Any]) -> Any:
        """Sent twice with one key: one row. With another body the key is refused."""
        key = {**room.headers, "Idempotency-Key": uuid4().hex}
        first, again = (client.post(f"/v1{path}", headers=key, json=body) for _ in range(2))
        assert (first.status_code, again.json()) == (201, first.json())
        other = {**body, "name": "Otro"} if "name" in body else {**body, "note": "Otra"}
        assert client.post(f"/v1{path}", headers=key, json=other).status_code == 409
        return first.json()

    supplier = twice("/suppliers", {"name": "La Central"})
    area = twice("/storage-areas", {"location_id": LOC, "name": "Cava"})
    packs = [{"name": "caja", "qty_base": "4260", "is_default": True}]
    level = {"location_id": LOC, "storage_area_id": area["id"]}
    body = {"name": "Refresco", "base_unit": "ml", "purchase_units": packs, "levels": [level],
            "default_supplier_id": supplier["id"], "unit_cost": "0.05"}  # fmt: skip
    made = twice("/ingredients", body)
    lines = [{"ingredient_id": made["id"], "qty": "2", "unit": "caja"}]
    opening = {"location_id": LOC, "kind": "opening_balance", "lines": lines}
    moved = twice("/inventory/adjustments", opening)["movements"]
    assert [(m["kind"], m["qty_delta"], m["value"]) for m in moved] == [
        ("opening_balance", "8520", 42600)
    ]
    assert room.stock(made["id"]) == 8520
    room.call("POST", "/inventory/adjustments", 409, json=opening)
    room.call("POST", "/storage-areas", 409, json={"location_id": LOC, "name": "Cava"})
    names = [x["name"] for x in room.call("GET", "/suppliers?limit=200")["items"]]
    assert names.count("La Central") == 1


def test_a_recipe_someone_else_changed_is_not_written_over(room: Room) -> None:
    made = room.call("POST", "/ingredients", 201, json={"name": "Masa 2231", "base_unit": "g"})

    def save(qty: str, status: int = 201, **seen: int) -> Any:
        body = {
            "target_kind": "menu_item",
            "target_id": str(demo.MENU_ITEMS[0].id),
            "yield_qty": "1",
        }
        lines = [{"ingredient_id": made["id"], "qty": qty, "unit": "g"}]
        return room.call("POST", "/recipes", status, json={**body, "lines": lines, **seen})

    first = save("1")  # not sent: saved as before
    was = first["recipe_version"]
    theirs = save("2", recipe_version=was)
    assert theirs["recipe_version"] == was + 1  # the same day too: the other screen can tell
    refused = save("3", 409, recipe_version=was)
    assert refused["error"]["code"] == "version_conflict"
    assert save("2", recipe_version=was) == theirs  # a retry of what is stored writes nothing
    assert save("3", recipe_version=was + 1)["recipe_version"] == was + 2


def test_a_recipe_of_a_later_day_is_not_what_the_version_is_compared_with(room: Room) -> None:
    """As `app.upsert_recipe`: the version is that of the recipe in effect today; a draft or a
    recipe of a later day does not move it."""
    made = room.call("POST", "/ingredients", 201, json={"name": "Masa futura", "base_unit": "g"})
    later = str(dt.date.today() + dt.timedelta(days=400))

    def save(qty: str, status_code: int = 201, **extra: Any) -> Any:
        body = {"target_kind": "menu_item", "target_id": str(demo.MENU_ITEMS[1].id)}
        lines = [{"ingredient_id": made["id"], "qty": qty, "unit": "g"}]
        sent = {**body, "yield_qty": "1", "lines": lines, **extra}
        return room.call("POST", "/recipes", status_code, json=sent)

    first = save("1")["recipe_version"]
    draft = save("2", status="draft", recipe_version=first)["recipe_version"]
    today = save("3", recipe_version=first)["recipe_version"]  # the draft did not move it
    assert (draft, today) == (first + 1, first + 2)
    future = save("4", effective_from=later, recipe_version=today)["recipe_version"]
    # a save that would start before the later one is refused, whatever it says it saw
    for seen in (today, future):
        assert save("5", 422, recipe_version=seen)["error"]["code"] == "validation_error"
    save("5", 409, effective_from=later, recipe_version=future)
    assert save("5", effective_from=later, recipe_version=today)["recipe_version"] == future + 1
