"""TM-1934 (proposed, recommended default; waiter loop r79) in the mock: a manager reorders,
renames and hides menu categories with `PATCH /v1/menu/categories/{id}` (no contract change), a
waiter is refused by the server, and what a manager changes reaches a tablet in its snapshot and
with its next pull, as the tablet's categories (`menu_categories`)."""

from collections.abc import Iterator
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_personal_al_momento_1764 import MANAGER, Tablet

from tamal_contracts import catalog as c
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
WAITER = {"Authorization": "Bearer mock-waiter"}


def _listed(**params: str) -> list[c.MenuCategory]:
    got = client.get("/v1/menu/categories", params={"limit": "200", **params}, headers=MANAGER)
    assert got.status_code == 200, got.text
    return [c.MenuCategory.model_validate(x) for x in got.json()["items"]]


def _patch(category: c.MenuCategory, **body: object) -> c.MenuCategory:
    done = client.patch(f"/v1/menu/categories/{category.id}", json=body, headers=MANAGER)
    assert done.status_code == 200, done.text
    return c.MenuCategory.model_validate(done.json())


@pytest.fixture(autouse=True)
def _leave_the_categories_as_they_were() -> Iterator[None]:
    before = {x.id: x for x in _listed(include_inactive="true")}
    yield
    for x in before.values():
        _patch(x, name=x.name, sort_order=x.sort_order, is_active=x.is_active)


def _by_name(name: str) -> c.MenuCategory:
    return next(x for x in _listed(include_inactive="true") if x.name == name)


def test_a_manager_puts_bebidas_first_and_the_list_follows() -> None:
    bebidas = _by_name("Bebidas")
    moved = _patch(bebidas, sort_order=-5)
    assert moved.sort_order == -5
    assert _by_name("Bebidas").sort_order == -5


def test_a_change_reaches_a_tablet_in_its_snapshot_and_its_next_pull() -> None:
    tablet = Tablet(uuid4().hex)
    cursor = tablet.snapshot().cursor
    bebidas, postres = _by_name("Bebidas"), _by_name("Postres")
    empty = c.MenuCategory.model_validate(
        client.post("/v1/menu/categories", json={"name": "Vacía 1934"}, headers=MANAGER).json()
    )
    cursor = tablet.snapshot().cursor
    _patch(bebidas, sort_order=-5)
    _patch(postres, name="Postres de la casa")
    _patch(empty, is_active=False)
    sent = {x.id: x for x in tablet.pull(cursor).changes.menu_categories.upserts}
    assert sent[bebidas.id].sort_order == -5
    assert sent[postres.id].name == "Postres de la casa"
    assert sent[empty.id].is_active is False
    assert all(x.target_food_cost_pct is None for x in sent.values())  # a device never gets it
    fresh = {x.id: x for x in tablet.snapshot().menu_categories}
    assert fresh[bebidas.id].sort_order == -5
    assert fresh[postres.id].name == "Postres de la casa"
    assert fresh[empty.id].is_active is False


def test_a_category_with_active_dishes_is_not_hidden_and_an_empty_one_is() -> None:
    tacos = _by_name("Tacos")
    refused = client.patch(
        f"/v1/menu/categories/{tacos.id}", json={"is_active": False}, headers=MANAGER
    )
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "conflict"
    assert _by_name("Tacos").is_active is True
    empty = client.post("/v1/menu/categories", json={"name": "Sin platillos"}, headers=MANAGER)
    gone = client.delete(f"/v1/menu/categories/{empty.json()['id']}", headers=MANAGER)
    assert gone.status_code == 204, gone.text
    assert _by_name("Sin platillos").is_active is False


def test_a_category_made_in_the_menu_editor_reaches_a_tablet() -> None:
    tablet = Tablet(uuid4().hex)
    cursor = tablet.snapshot().cursor
    made = client.post("/v1/menu/categories", json={"name": "Brunch 1934"}, headers=MANAGER)
    assert made.status_code == 201, made.text
    sent = {x.id for x in tablet.pull(cursor).changes.menu_categories.upserts}
    assert made.json()["id"] in {str(i) for i in sent}
    assert made.json()["id"] in {str(x.id) for x in tablet.snapshot().menu_categories}


def test_a_waiter_cannot_reorder_rename_or_hide_a_category() -> None:
    bebidas = _by_name("Bebidas")
    for body in ({"sort_order": -5}, {"name": "Otra"}, {"is_active": False}):
        refused = client.patch(f"/v1/menu/categories/{bebidas.id}", json=body, headers=WAITER)
        assert refused.status_code == 403, refused.text
    assert _by_name("Bebidas") == bebidas
    assert bebidas.id == demo.CAT_DRINKS
