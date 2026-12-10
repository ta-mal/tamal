"""#477 (proposed, the recommended default): the back office sets the least an item sold by weight
may weigh on the real API (`min_weight_kg` on `POST` and `PATCH /v1/menu/items`, contract v0.22.5),
against the database.

Rodrigo, the owner, marks the fish sold by weight with a minimum of 0.1 kg: `200` with the item as
Centro's devices see it ("0.1", the version up), one audit row `menu_item.updated` with the
minimum before and after, and the change reaches the devices' next pull. "0.10" again is the same
value and writes nothing; a null clears it. Lupita, manager of Centro only, sets it on Centro's own
special but not on the fish every location sells (`403`). A weight under 1 g or over 1000 kg is
`422` and changes nothing. A new item is created with one.
"""

from collections.abc import Iterator
from decimal import Decimal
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
    return m.qr.one("select min_weight_kg from public.menu_item where id = %s", (which,))


def test_the_owner_sets_a_minimum_for_the_arrachera(m: Menu) -> None:
    before = m.pulled(m.fish)
    got = item(m.patch(OWNER, m.fish, {"sold_by_weight": True, "min_weight_kg": "0.10"}))
    assert (got.sold_by_weight, got.min_weight_kg, got.version) == (True, Decimal("0.1"), 2)
    assert stored(m, m.fish) == Decimal("0.1")
    wire = m.call("GET", f"/v1/menu/items/{m.fish}", OWNER).json()
    assert wire["min_weight_kg"] == "0.1"
    assert m.audits(m.fish) == [
        (
            OWNER,
            {"sold_by_weight": False, "min_weight_kg": None},
            {"sold_by_weight": True, "min_weight_kg": "0.1"},
        )
    ]
    assert m.pulled(m.fish) > before  # Centro's devices get it in their next pull


def test_the_same_minimum_again_writes_nothing_and_a_null_clears_it(m: Menu) -> None:
    assert item(m.patch(OWNER, m.fish, {"min_weight_kg": "0.1"})).version == 2
    again = item(m.patch(OWNER, m.fish, {"min_weight_kg": "0.100", "version": 2}))
    assert (again.min_weight_kg, again.version) == (Decimal("0.1"), 2)
    assert len(m.audits(m.fish)) == 1
    cleared = item(m.patch(OWNER, m.fish, {"min_weight_kg": None}))
    assert (cleared.min_weight_kg, cleared.version) == (None, 3)
    assert stored(m, m.fish) is None
    assert len(m.audits(m.fish)) == 2


def test_a_weight_under_a_gram_or_over_a_tonne_is_refused(m: Menu) -> None:
    for bad in ("0.0005", "0", "1000.5"):
        assert m.patch(OWNER, m.fish, {"min_weight_kg": bad}).status_code == 422
    assert stored(m, m.fish) is None and m.audits(m.fish) == []
    assert m.patch(OWNER, m.fish, {"min_weight_kg": "0.001"}).status_code == 200


def test_lupita_sets_it_on_centros_special_but_not_on_the_fish(m: Menu) -> None:
    assert item(m.patch(MANAGER, m.special, {"min_weight_kg": "0.25"})).min_weight_kg == Decimal(
        "0.25"
    )
    refused = m.patch(MANAGER, m.fish, {"min_weight_kg": "0.25"})
    assert error(refused)[:2] == (403, "forbidden")
    assert stored(m, m.fish) is None and m.audits(m.fish) == []


def test_a_new_item_is_created_with_one(m: Menu) -> None:
    body = {
        "name": "Arrachera por kilo",
        "category_id": str(m.category),
        "price": 48000,
        "sold_by_weight": True,
        "min_weight_kg": "0.1",
    }
    made = item(m.call("POST", "/v1/menu/items", OWNER, json=body))
    m.made.append(made.id)
    assert (made.sold_by_weight, made.min_weight_kg) == (True, Decimal("0.1"))
    assert stored(m, made.id) == Decimal("0.1")
    plain = item(m.call("POST", "/v1/menu/items", OWNER, json={**body, "min_weight_kg": None}))
    m.made.append(plain.id)
    assert plain.min_weight_kg is None
