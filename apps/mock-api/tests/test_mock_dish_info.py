"""#1544: the demo menu says what some dishes have and which allergens they contain, so the POS can
answer "¿trae cacahuate?"; the menu editor's `PATCH` and `POST` set both."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import catalog as c
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
PASTOR = demo.ITEM[demo.item_id("P001")]


@pytest.fixture(autouse=True)
def demo_menu() -> Iterator[None]:
    """The patches below bump the demo item's version, which other files read: start and end on
    the demo's menu."""
    STATE.menu.clear()
    yield
    STATE.menu.clear()


def _menu() -> dict[str, c.MenuItem]:
    rows = client.get("/v1/menu/items", params={"limit": 200}).json()["items"]
    return {m["name"]: c.MenuItem.model_validate(m) for m in rows}


def test_the_demo_menu_has_a_dish_with_peanut_and_a_dish_with_no_allergen_data() -> None:
    menu = _menu()
    pastor = menu[PASTOR.name]
    assert pastor.description is not None and "cacahuate" in pastor.description
    assert c.Allergen.peanut in pastor.allergens
    assert menu["Cerveza Victoria"].allergens == []
    assert menu["Cerveza Victoria"].description is None
    assert any(m.description and not m.allergens for m in menu.values())


def test_the_editor_sets_and_clears_them() -> None:
    url = f"/v1/menu/items/{PASTOR.id}"
    got = client.patch(url, json={"description": "Con piña", "allergens": ["sesame", "milk"]})
    assert got.status_code == 200
    assert got.json()["description"] == "Con piña"
    assert got.json()["allergens"] == ["milk", "sesame"]
    cleared = client.patch(url, json={"description": None, "allergens": []}).json()
    assert cleared["description"] is None and cleared["allergens"] == []
    assert client.patch(url, json={"allergens": ["cacahuate"]}).status_code == 422


def test_a_new_dish_takes_them() -> None:
    body = {"name": "Mole con pollo", "category_id": str(PASTOR.category_id), "price": 12000,
            "description": "Pollo en mole poblano", "allergens": ["peanut", "sesame"]}  # fmt: skip
    made = client.post("/v1/menu/items", json=body)
    assert made.status_code == 201
    assert made.json()["allergens"] == ["peanut", "sesame"]
    client.delete(f"/v1/menu/items/{made.json()['id']}")
