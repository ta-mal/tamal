"""TM-202: what an invoice line probably is, with no database."""

# ruff: noqa: E501

from decimal import Decimal
from uuid import UUID, uuid4

import pytest

from mermia_api.ingestion.cfdi_units import Pack, UnitHeld, base_per_unit
from mermia_api.ingestion.price_match import Catalog, Ingredient
from mermia_api.ingestion.purchase_match import Alias, Known, Suggestion, pack_in_text, suggest
from mermia_contracts.keys import normalize_name

TOMATO, LIME, OIL, EGG, OLIVE, OLD = (uuid4() for _ in range(6))
CLEAN, RENT = uuid4(), uuid4()
NAMES = {
    TOMATO: ("Jitomate", "g"), LIME: ("Limón", "g"), OIL: ("Aceite", "ml"), EGG: ("Huevo", "pza"),
    OLIVE: ("Aceite de oliva", "ml"), OLD: ("Pepino", "g"),
}  # fmt: skip


def known(**aliases: Alias) -> Known:
    every = {id: Ingredient(id, name, unit) for id, (name, unit) in NAMES.items()}
    return Known(
        catalog=Catalog(
            by_name={normalize_name(i.name): [i] for i in every.values()},
            by_id=every,
            aliases={},
            tenant_conversions=[],
            own_conversions={EGG: [("kg", "pza", Decimal(16)), ("caja", "pza", Decimal(360))]},
        ),
        buyable={TOMATO, LIME, OIL, EGG, OLIVE},
        aliases={k.replace("_", " "): v for k, v in aliases.items()},
        categories={CLEAN: "Limpieza", RENT: "Renta"},
    )


def of(text: str, code: str = "KGM", qty: str = "2", **aliases: Alias) -> Suggestion:
    return suggest(text, code, Decimal(qty), known(**aliases))


@pytest.mark.parametrize(
    ("text", "base", "holds"),
    [
        ("JITOMATE SALADETTE 10K", "g", "10000"), ("QUESO 1.5 KG", "g", "1500"),
        ("SAL 500GRS", "g", "500"), ("CREMA (900 ML)", "ml", "900"), ("ACEITE 20 LTS", "ml", "20000"),
        ("REFRESCO C/24", "pza", "24"), ("HUEVO 30 PZAS", "pza", "30"),
        ("REFRESCO C/24 355 ML", "pza", "24"),
        ("REFRESCO C/24 355 ML", "ml", None), ("HARINA 6X2KG", "g", None), ("QUESO 1/2 KG", "g", None),
        ("AGUA 1,000 ML", "ml", None), ("ACEITE 1,5L", "ml", None), ("ACEITE 20 L", "g", None),
        ("SAL 1 KG 500 G", "g", None), ("JITOMATE", "g", None), ("CLAVE 10KA", "g", None),
        ("SAL 0 KG", "g", "0"),
    ],
)  # fmt: skip
def test_a_pack_is_read_only_when_it_is_plain(text: str, base: str, holds: str | None) -> None:
    assert pack_in_text(text, base) == (None if holds is None else Decimal(holds))


def test_what_was_taught_is_known_and_the_rest_is_a_guess() -> None:
    pack = Alias(TOMATO, None, Pack(Decimal(9500), "g", "XBX"))
    assert of("Tom  Sál 10K", "XBX", tom_sal_10k=pack) == Suggestion(
        "matched", TOMATO, Decimal(19000)
    )
    assert of("TOM SAL", "XPK", tom_sal=pack) == Suggestion(
        "matched", TOMATO
    )  # a pack of a box only
    assert of("TOM SAL", "KGM", tom_sal=pack) == Suggestion("matched", TOMATO, Decimal(2000))
    old = Alias(TOMATO, None, Pack(Decimal(9500), "g"))  # of a unit nobody wrote down
    assert of("TOM SAL", "XBX", tom_sal=old) == Suggestion("matched", TOMATO)
    assert of("jitomates") == Suggestion("suggested", TOMATO, Decimal(2000))


def test_the_very_name_is_known_when_its_quantity_needs_no_asking() -> None:
    assert of("  LIMON ") == Suggestion("matched", LIME, Decimal(2000))
    assert of("LIMON", "XBX") == Suggestion("suggested", LIME)
    assert of("LIMON AGRIO") == Suggestion("suggested", LIME, Decimal(2000))
    assert of("PEPINO") == Suggestion("unmatched")  # archived
    # taught as an expense the caller cannot save, or as an ingredient archived since: ask
    assert of("LIMON", limon=Alias(None, UUID(int=1))).match == "suggested"
    assert of("LIMON", limon=Alias(OLD, None)).match == "suggested"
    two = known()
    two.catalog.by_name["limon"].append(two.catalog.by_id[TOMATO])
    assert suggest("LIMON", "KGM", Decimal(1), two) == Suggestion("unmatched")


def test_the_longest_name_in_the_text_wins_and_an_archived_one_does_not_count() -> None:
    assert of("ACEITE OLIVA EXTRA 5 L", "H87").ingredient_id == OLIVE
    assert of("ACEITE VEGETAL 1 L", "H87") == Suggestion("suggested", OIL, Decimal(2000))
    assert of("LIMON Y JITOMATE") == Suggestion("unmatched")
    assert of("PEPINO") == Suggestion("unmatched")
    assert of("X", x=Alias(OLD, None)) == Suggestion("unmatched")


def test_a_cleaning_product_is_offered_as_an_expense_of_the_tenants_own() -> None:
    assert of("JABON LIQUIDO LIMON", "H87") == Suggestion("unmatched", category_id=CLEAN)
    rent = Alias(None, RENT)
    assert of("LOCAL", "E48", local=rent) == Suggestion("matched", category_id=RENT)
    assert of("LOCAL", "E48", local=Alias(None, UUID(int=1))) == Suggestion("unmatched")
    none = Known(catalog=known().catalog)
    assert suggest("CLORO", "H87", Decimal(1), none) == Suggestion("unmatched")


def test_the_ingredients_own_units_come_before_the_text() -> None:
    assert of("HUEVO", "KGM").qty_base == 32
    assert of("HUEVO C/30", "XBX").qty_base == 720
    assert of("HUEVO C/30", "H87").qty_base == 60
    assert of("HUEVO", "H87").qty_base == 2
    assert of("HUEVO", "XPK").qty_base is None


def test_a_quantity_the_column_cannot_hold_is_asked() -> None:
    assert of("JITOMATE", qty="0.0000000001").qty_base is None
    assert of("JITOMATE", qty="999999999999").qty_base is None


def test_the_price_loader_does_not_borrow_the_pack_of_another_unit() -> None:
    box = Pack(Decimal(10), "kg", "XBX")
    assert base_per_unit("xbx", "g", box, {}) == 10000
    with pytest.raises(UnitHeld):
        base_per_unit("XBG", "g", box, {})
