"""#1544 (proposed, the recommended default): the back office says what a dish has and its allergens
on the real API (`description` and `allergens` on `POST` and `PATCH /v1/menu/items`, contract
v0.104.0), against the database.

Rodrigo, the owner, writes what the fish of the day has and marks fish and sesame: `200` with both
as Centro's devices see them (the reader a snapshot and a pull use), the allergens once each in the
set's order, one audit row with before and after, and the change reaches the devices' next pull.
The same values again write nothing; a null clears the description and `[]` the allergens; a null
`allergens`, an unknown allergen or a blank description is `422` and changes nothing. A new item is
created with both; an older one has none.
"""

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from menu_rig import Menu, menu_rig
from pairing_rig import OWNER

from tamal_contracts.catalog import Allergen, MenuItem

pytestmark = pytest.mark.db

SAYS = "Pescado a la talla con salsa de ajonjolí"


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


def item(answer: Any) -> MenuItem:
    assert answer.status_code in (200, 201), answer.text
    return MenuItem.model_validate(answer.json())


def stored(m: Menu, which: Any) -> Any:
    sql = "select description, allergens from public.menu_item where id = %s"
    return m.qr.admin.execute(sql, (which,)).fetchone()


def refused(m: Menu, sql: str, args: tuple[Any, ...]) -> bool:
    try:
        m.qr.admin.execute(sql, args)  # autocommit: a refused one changes nothing
    except psycopg.errors.IntegrityError:
        return True
    return False


def test_an_item_written_before_has_none(m: Menu) -> None:
    got = item(m.call("GET", f"/v1/menu/items/{m.fish}", OWNER))
    assert (got.description, got.allergens) == (None, [])


def test_the_owner_writes_what_the_fish_has_and_its_allergens(m: Menu) -> None:
    before = m.pulled(m.fish)
    body = {"description": SAYS, "allergens": ["sesame", "fish", "sesame"]}
    got = item(m.patch(OWNER, m.fish, body))
    assert got.description == SAYS
    assert got.allergens == [Allergen.fish, Allergen.sesame]
    assert stored(m, m.fish) == (SAYS, ["fish", "sesame"])
    read = m.call("GET", f"/v1/menu/items/{m.fish}", OWNER).json()
    assert (read["description"], read["allergens"]) == (SAYS, ["fish", "sesame"])
    assert m.audits(m.fish) == [
        (
            OWNER,
            {"description": None, "allergens": []},
            {"description": SAYS, "allergens": ["fish", "sesame"]},
        )
    ]
    assert m.pulled(m.fish) > before


def test_the_same_again_writes_nothing_and_null_and_empty_clear(m: Menu) -> None:
    body = {"description": SAYS, "allergens": ["fish"]}
    assert item(m.patch(OWNER, m.fish, body)).version == 2
    assert item(m.patch(OWNER, m.fish, {**body, "allergens": ["fish", "fish"]})).version == 2
    assert len(m.audits(m.fish)) == 1
    cleared = item(m.patch(OWNER, m.fish, {"description": None, "allergens": []}))
    assert (cleared.description, cleared.allergens, cleared.version) == (None, [], 3)
    assert stored(m, m.fish) == (None, [])


def test_what_is_not_an_allergen_or_a_description_is_refused(m: Menu) -> None:
    for bad in (
        {"allergens": None},
        {"allergens": ["cacahuate"]},
        {"allergens": "fish"},
        {"description": "   "},
        {"description": "x" * 241},
    ):
        assert m.patch(OWNER, m.fish, bad).status_code == 422, bad
    assert stored(m, m.fish) == (None, []) and m.audits(m.fish) == []


def test_the_table_refuses_what_the_api_would(m: Menu) -> None:
    """Whatever writes the row (a later import, a hand repair), the table keeps the rules."""
    for sql in (
        "update public.menu_item set allergens = '{cacahuate}' where id = %s",
        "update public.menu_item set allergens = '{fish,NULL}' where id = %s",
        "update public.menu_item set description = ' ' where id = %s",
        "update public.menu_item set allergens = null where id = %s",
    ):
        assert refused(m, sql, (m.fish,)), sql
    assert stored(m, m.fish) == (None, [])


def test_a_new_item_is_created_with_both(m: Menu) -> None:
    body = {
        "name": "Mole con pollo",
        "category_id": str(m.category),
        "price": 12000,
        "description": "Pollo en mole poblano",
        "allergens": ["sesame", "peanut"],
    }
    made = item(m.call("POST", "/v1/menu/items", OWNER, json=body))
    m.made.append(made.id)
    assert made.allergens == [Allergen.peanut, Allergen.sesame]
    assert stored(m, made.id) == ("Pollo en mole poblano", ["peanut", "sesame"])
    plain = {k: v for k, v in body.items() if k not in ("description", "allergens")}
    bare = item(m.call("POST", "/v1/menu/items", OWNER, json=plain))
    m.made.append(bare.id)
    assert (bare.description, bare.allergens) == (None, [])
