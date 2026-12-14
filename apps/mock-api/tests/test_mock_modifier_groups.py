"""TM-158: what the menu editor does to modifier groups in the mock is remembered, as on the
real API: a created group is listed and read, a changed one keeps its options, an archived one
is hidden unless asked for, and the devices hear about every change."""

from collections.abc import Iterator
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
LOC = {"location_id": str(demo.LOC)}


@pytest.fixture(autouse=True)
def _leave_the_demo_groups_as_they_were() -> Iterator[None]:
    groups, seq = dict(STATE.groups), STATE.seq
    yield
    STATE.groups.clear()
    STATE.groups.update(groups)
    STATE.seq = seq


def _create(name: str = "Salsas de prueba") -> dict[str, Any]:
    made = client.post(
        "/v1/menu/modifier-groups",
        json={
            "name": name,
            "min_select": 0,
            "max_select": 2,
            "options": [{"name": "Verde", "price_delta": 0}, {"name": "Roja", "price_delta": 500}],
        },
    )
    assert made.status_code == 201, made.text
    body: dict[str, Any] = made.json()
    return body


def _listed(**query: str) -> list[dict[str, Any]]:
    answer = client.get("/v1/menu/modifier-groups", params={"limit": "200", **query})
    assert answer.status_code == 200, answer.text
    rows: list[dict[str, Any]] = answer.json()["items"]
    return rows


def test_a_created_group_is_listed_and_read() -> None:
    group = _create()
    assert group["id"] in {g["id"] for g in _listed()}
    read = client.get(f"/v1/menu/modifier-groups/{group['id']}")
    assert read.status_code == 200, read.text
    assert [o["name"] for o in read.json()["options"]] == ["Verde", "Roja"]


def test_a_changed_group_is_what_is_listed_next() -> None:
    group = _create()
    option = group["options"][0]
    sent = client.patch(
        f"/v1/menu/modifier-groups/{group['id']}",
        json={
            "name": "Salsas",
            "options": [{"id": option["id"], "name": "Verde picosa", "price_delta": 300}],
        },
    )
    assert sent.status_code == 200, sent.text
    seen = next(g for g in _listed() if g["id"] == group["id"])
    assert seen["name"] == "Salsas"
    assert seen["version"] == 2
    active = [(o["name"], o["price_delta"]) for o in seen["options"] if o["is_active"]]
    assert active == [("Verde picosa", 300)]


def test_an_option_left_out_of_the_full_list_is_deactivated_not_lost() -> None:
    group = _create()
    keep = group["options"][0]
    left_out = group["options"][1]
    client.patch(
        f"/v1/menu/modifier-groups/{group['id']}",
        json={"options": [{"id": keep["id"], "name": keep["name"]}]},
    )
    seen = next(g for g in _listed() if g["id"] == group["id"])
    by_id = {o["id"]: o for o in seen["options"]}
    assert by_id[left_out["id"]]["is_active"] is False
    assert by_id[keep["id"]]["is_active"] is True


def test_an_archived_group_is_hidden_unless_asked_for() -> None:
    group = _create()
    assert client.delete(f"/v1/menu/modifier-groups/{group['id']}").status_code == 204
    assert group["id"] not in {g["id"] for g in _listed()}
    shown = next(g for g in _listed(include_inactive="true") if g["id"] == group["id"])
    assert shown["is_active"] is False


def test_a_group_an_active_item_still_uses_cannot_be_archived() -> None:
    """As the real API (TM-155): 409 `conflict`, and nothing changes."""
    used = demo.G_EXTRAS
    gone = client.delete(f"/v1/menu/modifier-groups/{used}")
    assert gone.status_code == 409
    assert gone.json()["error"]["code"] == "conflict"
    assert str(used) in {g["id"] for g in _listed()}
    # Once no active item asks for it, it can go.
    group = _create()
    item = client.post(
        "/v1/menu/items",
        json={
            "name": "Con grupo",
            "category_id": str(demo.CATEGORIES[0].id),
            "price": 1000,
            "modifier_group_ids": [group["id"]],
        },
    ).json()
    assert client.delete(f"/v1/menu/modifier-groups/{group['id']}").status_code == 409
    client.delete(f"/v1/menu/items/{item['id']}")
    assert client.delete(f"/v1/menu/modifier-groups/{group['id']}").status_code == 204
    STATE.menu.pop(UUID(item["id"]), None)


def test_a_group_changed_since_it_was_read_is_a_409() -> None:
    group = _create()
    client.patch(f"/v1/menu/modifier-groups/{group['id']}", json={"name": "Otro"})
    late = client.patch(
        f"/v1/menu/modifier-groups/{group['id']}", json={"name": "Tarde", "version": 1}
    )
    assert late.status_code == 409
    assert late.json()["error"]["code"] == "version_conflict"


def test_the_devices_get_a_new_or_changed_group_in_the_snapshot_and_the_next_pull() -> None:
    before = str(STATE.seq)
    group = _create()
    snap = client.get("/v1/pos/snapshot", params=LOC).json()
    assert group["id"] in {g["id"] for g in snap["modifier_groups"]}
    # The demo's own groups are still there.
    assert str(demo.G_EXTRAS) in {g["id"] for g in snap["modifier_groups"]}
    client.patch(f"/v1/menu/modifier-groups/{group['id']}", json={"name": "Renombrado"})
    pulled = STATE.pull(before, 100)
    names = [g.name for g in pulled.changes.modifier_groups.upserts if str(g.id) == group["id"]]
    assert names, "the pull carries the group"
    assert names[-1] == "Renombrado"


def test_a_group_that_is_not_there_is_404() -> None:
    missing = UUID(int=1)
    assert client.get(f"/v1/menu/modifier-groups/{missing}").status_code == 404
    assert client.delete(f"/v1/menu/modifier-groups/{missing}").status_code == 404
