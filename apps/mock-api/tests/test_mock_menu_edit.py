"""TM-158: what the menu editor does in the mock is remembered, as on the real API: a created
dish is listed (and reaches the devices), an archived one is hidden unless asked for."""

from collections.abc import Iterator
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)


@pytest.fixture(autouse=True)
def _leave_the_demo_menu_as_it_was() -> Iterator[None]:
    menu, categories = dict(STATE.menu), list(STATE.new_categories)
    yield
    STATE.menu.clear()
    STATE.menu.update(menu)
    STATE.new_categories[:] = categories


def _create(name: str = "Torta de prueba", price: int = 9500) -> dict[str, object]:
    category = demo.CATEGORIES[0].id
    made = client.post(
        "/v1/menu/items", json={"name": name, "category_id": str(category), "price": price}
    )
    assert made.status_code == 201, made.text
    body: dict[str, object] = made.json()
    return body


def _listed(**query: str) -> list[dict[str, object]]:
    answer = client.get("/v1/menu/items", params={"limit": "200", **query})
    assert answer.status_code == 200, answer.text
    rows: list[dict[str, object]] = answer.json()["items"]
    return rows


def test_a_created_item_is_listed_read_and_updated() -> None:
    item = _create()
    assert item["id"] in {i["id"] for i in _listed()}
    assert client.get(f"/v1/menu/items/{item['id']}").json()["price"] == 9500
    changed = client.patch(f"/v1/menu/items/{item['id']}", json={"price": 10000})
    assert changed.status_code == 200, changed.text
    assert next(i for i in _listed() if i["id"] == item["id"])["price"] == 10000


def test_a_created_item_reaches_the_devices() -> None:
    item = _create()
    snap = client.get("/v1/pos/snapshot", params={"location_id": str(demo.LOC)}).json()
    assert item["id"] in {m["id"] for m in snap["menu_items"]}


def test_an_archived_item_is_hidden_unless_asked_for() -> None:
    item = _create()
    gone = client.delete(f"/v1/menu/items/{item['id']}")
    assert gone.status_code == 204
    assert item["id"] not in {i["id"] for i in _listed()}
    shown = _listed(include_inactive="true")
    assert next(i for i in shown if i["id"] == item["id"])["is_active"] is False


def test_the_list_filters_by_category_and_search() -> None:
    item = _create(name="Zzyzx especial")
    assert [i["id"] for i in _listed(q="zzyzx")] == [item["id"]]
    other = next(c.id for c in demo.CATEGORIES if str(c.id) != item["category_id"])
    assert item["id"] not in {i["id"] for i in _listed(category_id=str(other))}


def test_a_created_category_is_listed_and_can_hold_an_item() -> None:
    made = client.post("/v1/menu/categories", json={"name": "Postres de prueba"})
    assert made.status_code == 201, made.text
    listed = client.get("/v1/menu/categories", params={"limit": "200"}).json()["items"]
    assert made.json()["id"] in {c["id"] for c in listed}
    again = client.get(f"/v1/menu/categories/{made.json()['id']}")
    assert again.status_code == 200


def test_an_item_that_is_not_there_is_404() -> None:
    missing = UUID(int=1)
    assert client.delete(f"/v1/menu/items/{missing}").status_code == 404
