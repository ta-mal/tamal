"""#750 (proposed, the recommended default): the back office sets an open-price dish's own price
floor on the real API (`min_price` on `POST` and `PATCH /v1/menu/items`, contract v0.37.0),
against the database.

Rodrigo, the owner, gives the fish of the day a floor of 150 pesos: `200` with the item as Centro's
devices see it (15000, the version up), one audit row `menu_item.updated` with the floor before and
after, and the change reaches the devices' next pull. The same value again writes nothing; a null
clears it. Lupita, manager of Centro only, sets it on Centro's own special but not on the fish
every location sells (`403`). A floor of 0, a negative one or one with decimals is `422` and
changes nothing. A new item is created with one.
"""

from collections.abc import Iterator
from typing import Any

import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import MANAGER, OWNER

from tamal_contracts.catalog import MenuItem

pytestmark = pytest.mark.db


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


def item(answer: Any) -> MenuItem:
    assert answer.status_code in (200, 201), answer.text
    return MenuItem.model_validate(answer.json())


def stored(m: Menu, which: Any) -> Any:
    return m.qr.one("select min_price from public.menu_item where id = %s", (which,))


def test_the_owner_sets_a_floor_for_the_fish_of_the_day(m: Menu) -> None:
    before = m.pulled(m.fish)
    got = item(m.patch(OWNER, m.fish, {"open_price": True, "min_price": 15000}))
    assert (got.open_price, got.min_price, got.version) == (True, 15000, 2)
    assert stored(m, m.fish) == 15000
    assert m.call("GET", f"/v1/menu/items/{m.fish}", OWNER).json()["min_price"] == 15000
    assert m.audits(m.fish) == [
        (
            OWNER,
            {"open_price": False, "min_price": None},
            {"open_price": True, "min_price": 15000},
        )
    ]
    assert m.pulled(m.fish) > before


def test_the_same_floor_again_writes_nothing_and_a_null_clears_it(m: Menu) -> None:
    assert item(m.patch(OWNER, m.fish, {"min_price": 15000})).version == 2
    again = item(m.patch(OWNER, m.fish, {"min_price": 15000, "version": 2}))
    assert (again.min_price, again.version) == (15000, 2)
    assert len(m.audits(m.fish)) == 1
    cleared = item(m.patch(OWNER, m.fish, {"min_price": None}))
    assert (cleared.min_price, cleared.version) == (None, 3)
    assert stored(m, m.fish) is None
    assert len(m.audits(m.fish)) == 2


def test_a_floor_of_zero_a_negative_one_or_with_decimals_is_refused(m: Menu) -> None:
    for bad in (0, -5, 150.5, "150"):
        assert m.patch(OWNER, m.fish, {"min_price": bad}).status_code == 422
    assert stored(m, m.fish) is None and m.audits(m.fish) == []


def test_lupita_sets_it_on_centros_special_but_not_on_the_fish(m: Menu) -> None:
    assert item(m.patch(MANAGER, m.special, {"min_price": 9000})).min_price == 9000
    refused = m.patch(MANAGER, m.fish, {"min_price": 9000})
    assert error(refused)[:2] == (403, "forbidden")
    assert stored(m, m.fish) is None and m.audits(m.fish) == []


def test_a_new_item_is_created_with_one(m: Menu) -> None:
    body = {
        "name": "Pescado del día",
        "category_id": str(m.category),
        "price": 0,
        "open_price": True,
        "min_price": 15000,
    }
    made = item(m.call("POST", "/v1/menu/items", OWNER, json=body))
    m.made.append(made.id)
    assert (made.open_price, made.min_price) == (True, 15000)
    assert stored(m, made.id) == 15000
    plain = item(m.call("POST", "/v1/menu/items", OWNER, json={**body, "min_price": None}))
    m.made.append(plain.id)
    assert plain.min_price is None
