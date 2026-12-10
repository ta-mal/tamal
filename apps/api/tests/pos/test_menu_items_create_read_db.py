"""#463: the back office creates, archives and reads menu items on the real API (contract v0.22),
against the database.

Rodrigo adds "Agua de jamaica" at $35 everywhere: `201`, priced at Centro and Polanco from today,
one audit row `menu_item.created`; the same Idempotency-Key replays the answer. Lupita adds a dish
to Centro only, but not one every location sells (`403`) nor one at Polanco (`404`). Archiving
hides an item from the list and writes `menu_item.archived` once. The list and the read show each
item at a location, as a device there sees it.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from menu_rig import FISH_CENTRO, FISH_POLANCO, SPECIAL, Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO

from tamal_contracts.catalog import MenuItem

pytestmark = pytest.mark.db


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


def create(m: Menu, user: UUID, body: dict[str, Any], key: str | None = None) -> Any:
    headers = {"Idempotency-Key": key} if key else {}
    answer = m.qr.api.post("/v1/menu/items", json=body, headers={**m.qr.bearer(user), **headers})
    if answer.status_code == 201:
        m.made.append(UUID(answer.json()["id"]))
    return answer


def listed(m: Menu, user: UUID, query: str = "") -> list[UUID]:
    answer = m.call("GET", f"/v1/menu/items?limit=200{query}", user)
    assert answer.status_code == 200, answer.text
    return [UUID(x["id"]) for x in answer.json()["items"]]


def test_the_owner_adds_agua_de_jamaica_everywhere(m: Menu) -> None:
    body = {
        "name": "Agua de jamaica",
        "category_id": str(m.category),
        "price": 3500,
        "kind": "drink",
    }
    key = f"jamaica-{uuid4()}"  # kept by the API after the test: a new one each run
    answer = create(m, OWNER, body, key=key)
    assert answer.status_code == 201, answer.text
    got = MenuItem.model_validate(answer.json())
    assert (got.name, got.price, got.kind.value, got.version, got.is_active) == (
        "Agua de jamaica", 3500, "drink", 1, True,
    )  # fmt: skip
    for location in (CENTRO, POLANCO):
        assert m.prices(got.id, location) == [(3500, None, True, False)]
    assert m.audits(got.id, "menu_item.created")[0][0] == OWNER
    again = create(m, OWNER, body, key=key)
    assert (again.status_code, again.json()["id"]) == (201, str(got.id))
    assert len(m.audits(got.id, "menu_item.created")) == 1  # the replay made nothing new
    assert m.pulled(got.id, POLANCO) > 0


def test_lupita_adds_a_dish_to_centro_only(m: Menu) -> None:
    body = {"name": "Tacos de canasta", "category_id": str(m.category), "price": 2500}
    mine = create(m, MANAGER, {**body, "location_id": str(CENTRO), "station_id": str(m.grill)})
    assert mine.status_code == 201, mine.text
    got = MenuItem.model_validate(mine.json())
    assert (got.price, got.station_id) == (2500, m.grill)
    assert m.prices(got.id, POLANCO) == []
    assert error(create(m, MANAGER, body))[:2] == (403, "forbidden")
    polanco = create(m, MANAGER, {**body, "location_id": str(POLANCO)})
    assert error(polanco)[:2] == (404, "not_found")


def test_a_new_item_needs_a_category_the_catalog_has(m: Menu) -> None:
    body = {"name": "Agua", "category_id": str(uuid4()), "price": 3000}
    assert error(create(m, OWNER, body)) == (422, "validation_error", ["category_id"])
    station = {"name": "Agua", "category_id": str(m.category), "price": 3000,
               "station_id": str(m.grill)}  # fmt: skip
    assert error(create(m, OWNER, station)) == (422, "validation_error", ["station_id"])


def test_archiving_hides_the_special_and_is_audited_once(m: Menu) -> None:
    assert m.call("DELETE", f"/v1/menu/items/{m.special}", MANAGER).status_code == 204
    assert m.call("DELETE", f"/v1/menu/items/{m.special}", MANAGER).status_code == 204
    assert m.qr.one("select is_active from public.menu_item where id = %s", (m.special,)) is False
    assert m.audits(m.special, "menu_item.archived") == [
        (MANAGER, {"is_active": True}, {"is_active": False})
    ]
    assert m.special not in listed(m, OWNER, f"&location_id={CENTRO}")
    assert m.special in listed(m, OWNER, f"&location_id={CENTRO}&include_inactive=true")
    shared = m.call("DELETE", f"/v1/menu/items/{m.fish}", MANAGER)
    assert error(shared)[:2] == (403, "forbidden")
    unknown = m.call("DELETE", f"/v1/menu/items/{uuid4()}", OWNER)
    assert error(unknown)[:2] == (404, "not_found")


def test_an_item_is_read_as_a_device_at_the_location_sees_it(m: Menu) -> None:
    def read(user: UUID, item: UUID, location: UUID) -> Any:
        return m.call("GET", f"/v1/menu/items/{item}?location_id={location}", user)

    assert read(OWNER, m.fish, CENTRO).json()["price"] == FISH_CENTRO
    assert read(OWNER, m.fish, POLANCO).json()["price"] == FISH_POLANCO
    assert m.call("GET", f"/v1/menu/items/{m.special}", OWNER).json()["price"] == SPECIAL
    assert error(read(OWNER, m.special, POLANCO))[:2] == (404, "not_found")
    assert error(read(MANAGER, m.fish, POLANCO))[:2] == (404, "not_found")


def test_the_list_is_what_each_location_sells(m: Menu) -> None:
    centro = listed(m, OWNER, f"&location_id={CENTRO}")
    polanco = listed(m, OWNER, f"&location_id={POLANCO}")
    assert {m.fish, m.special} <= set(centro)
    assert m.fish in polanco and m.special not in polanco
    assert listed(m, OWNER, f"&location_id={CENTRO}&q=ESPECIAL") == [m.special]
    other = listed(m, OWNER, f"&location_id={CENTRO}&category_id={uuid4()}")
    assert other == []
    missing = m.call("GET", f"/v1/menu/items?location_id={uuid4()}", OWNER)
    assert error(missing)[:2] == (404, "not_found")
    assert error(m.call("GET", f"/v1/menu/items?location_id={POLANCO}", MANAGER))[:2] == (
        404, "not_found",
    )  # fmt: skip


def test_the_list_comes_in_pages(m: Menu) -> None:
    first = m.call("GET", f"/v1/menu/items?location_id={CENTRO}&limit=1", OWNER).json()
    assert len(first["items"]) == 1 and first["next_cursor"]
    second = m.call(
        "GET", f"/v1/menu/items?location_id={CENTRO}&limit=1&cursor={first['next_cursor']}", OWNER
    ).json()
    assert second["items"][0]["id"] > first["items"][0]["id"]
