"""#1544 (proposed, recommended default): a menu item says what it has (`description`) and which
of a fixed set of allergens it contains (`allergens`), so a waiter can answer "¿trae cacahuate?".
Both are optional: a menu written before v0.104.0 still loads, and an empty list means the
restaurant has not said (never "contains none")."""

from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import catalog

ITEM = {"id": str(UUID(int=1)), "name": "Tacos al pastor", "category_id": str(UUID(int=2)),
        "kind": "dish", "price": 6500, "tax_rate": "0.16", "version": 1}  # fmt: skip
CREATE = {"name": "Tacos al pastor", "category_id": str(UUID(int=2)), "price": 6500}


def test_an_older_menu_item_loads_with_no_description_and_no_allergens() -> None:
    got = catalog.MenuItem.model_validate(ITEM)
    assert got.description is None
    assert got.allergens == []


def test_the_allergens_are_the_fixed_set_in_wire_order() -> None:
    assert [a.value for a in catalog.Allergen] == [
        "peanut", "tree_nuts", "milk", "egg", "gluten", "soy",
        "fish", "shellfish", "sesame", "mustard", "celery", "sulfites",
    ]  # fmt: skip


def test_a_menu_item_carries_its_description_and_allergens() -> None:
    got = catalog.MenuItem.model_validate(
        {**ITEM, "description": "Tortilla de maíz, cerdo al pastor, piña", "allergens": ["peanut"]}
    )
    dumped = got.model_dump(mode="json")
    assert dumped["description"] == "Tortilla de maíz, cerdo al pastor, piña"
    assert dumped["allergens"] == ["peanut"]


def test_allergens_are_kept_once_each_in_the_set_order() -> None:
    got = catalog.MenuItemCreate.model_validate(
        {**CREATE, "allergens": ["sesame", "peanut", "sesame"]}
    )
    assert got.allergens == [catalog.Allergen.peanut, catalog.Allergen.sesame]


@pytest.mark.parametrize(
    "bad",
    [
        {"allergens": ["cacahuate"]},  # Spanish labels are the screen's, not the wire's
        {"allergens": "peanut"},
        {"allergens": ["peanut"] * 13},
        {"description": ""},
        {"description": "   "},
        {"description": "x" * 241},
        {"description": "\u200b"},  # shows as nothing
        {"description": "Con queso\u202e"},  # turns the text around
    ],
)
def test_a_write_refuses_what_is_not_an_allergen_or_a_short_description(
    bad: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        catalog.MenuItemUpdate.model_validate(bad)
    with pytest.raises(ValidationError):
        catalog.MenuItemCreate.model_validate({**CREATE, **bad})


def test_a_read_never_fails_on_what_the_row_holds() -> None:
    """Security review of #1548: a row written outside the API (an import, a hand repair) with a
    description Python reads as blank must not break the whole menu's snapshot."""
    got = catalog.MenuItem.model_validate({**ITEM, "description": "\x1c"})
    assert got.description is None
    kept = catalog.MenuItem.model_validate({**ITEM, "description": "Línea uno\nLínea dos"})
    assert kept.description == "Línea uno\nLínea dos"


def test_a_new_item_never_has_null_allergens() -> None:
    """On an update a null `allergens` is the API's 422 (`menu.NULLABLE` leaves it out)."""
    with pytest.raises(ValidationError):
        catalog.MenuItemCreate.model_validate({**CREATE, "allergens": None})


def test_an_update_clears_the_description_with_null_and_the_allergens_with_an_empty_list() -> None:
    assert catalog.MenuItemUpdate(description=None).model_fields_set == {"description"}
    assert catalog.MenuItemUpdate(allergens=[]).allergens == []
    assert "allergens" not in catalog.MenuItemUpdate().model_fields_set
    trimmed = catalog.MenuItemUpdate.model_validate({"description": "  Con queso  "})
    assert trimmed.description == "Con queso"
