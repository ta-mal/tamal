"""#1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): a combo's option
names its own station ("Sale por: Barra"), so the drink of a kids' combo goes to Barra. The mock
remembers the option's station, sends it to the devices, refuses a station the restaurant does not
have, and keeps the station a tablet copied onto a sold option."""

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


def _drinks(station: object) -> Any:
    return client.post(
        "/v1/menu/modifier-groups",
        json={
            "name": "Bebida del menú infantil",
            "min_select": 1,
            "max_select": 1,
            "options": [
                {"name": "Agua de jamaica", "station_id": station},
                {"name": "Leche"},
            ],
        },
    )


def test_an_option_keeps_its_own_station_and_the_devices_get_it() -> None:
    made = _drinks(str(demo.BAR))
    assert made.status_code == 201, made.text
    group = made.json()
    assert [o["station_id"] for o in group["options"]] == [str(demo.BAR), None]
    read = client.get(f"/v1/menu/modifier-groups/{group['id']}").json()
    assert [o["station_id"] for o in read["options"]] == [str(demo.BAR), None]
    snap = client.get("/v1/pos/snapshot", params=LOC).json()
    (sent,) = [g for g in snap["modifier_groups"] if g["id"] == group["id"]]
    assert [o["station_id"] for o in sent["options"]] == [str(demo.BAR), None]


def test_a_station_the_restaurant_does_not_have_is_refused() -> None:
    refused = _drinks(str(UUID(int=9)))
    assert refused.status_code == 422
    assert refused.json()["error"]["details"][0]["field"] == "options"
    assert all(g.name != "Bebida del menú infantil" for g in STATE.modifier_groups())


def test_a_change_can_move_an_option_back_to_the_items_station() -> None:
    group = _drinks(str(demo.BAR)).json()
    option = group["options"][0]
    changed = client.patch(
        f"/v1/menu/modifier-groups/{group['id']}",
        json={"options": [{"id": option["id"], "name": option["name"], "station_id": None}]},
    )
    assert changed.status_code == 200, changed.text
    active = [o for o in changed.json()["options"] if o["is_active"]]
    assert [o["station_id"] for o in active] == [None]
