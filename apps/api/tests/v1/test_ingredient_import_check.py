"""TM-186: what the import says is wrong in the rows, one case per rule, without a database."""

from decimal import Decimal
from typing import Any
from uuid import uuid4

import pytest

from mermia_api.v1.ingredient_import import Catalog, Dish, Known, check
from tamal_contracts import inventory as inv

LIMON = Known(uuid4(), "Limón", "g", cost=Decimal("0.03"))
SALSA = Known(uuid4(), "Salsa", "ml", is_prepared=True)
EMPTY = Known(uuid4(), "Adobo", "g", is_prepared=True, has_recipe=False)
OLD = Known(uuid4(), "Viejo", "g", is_active=False)
TWICE = [Known(uuid4(), "Queso", "g"), Known(uuid4(), "queso", "g")]
TACO = Dish(uuid4(), "Taco", [(LIMON.id, Decimal(10))], has_recipe=True)
CATALOG = Catalog(
    ingredients={"limon": [LIMON], "salsa": [SALSA], "adobo": [EMPTY], "viejo": [OLD],
                 "queso": TWICE},
    dishes={"taco": [TACO], "agua": [Dish(uuid4(), "Agua"), Dish(uuid4(), "Agua")],
            "sope": [Dish(uuid4(), "Sope", scheduled=True)], "torta": [Dish(uuid4(), "Torta")],
            "mole": [Dish(uuid4(), "Mole", has_recipe=True)]},
)  # fmt: skip


def one(**row: Any) -> dict[str, Any]:
    return {"row": 6, "name": "Sal", "unit": "kg", "cost": "10", **row}


def line(**row: Any) -> dict[str, Any]:
    return {"row": 9, "dish": "Torta", "ingredient": "Limón", "qty": "20", "unit": "g", **row}


def run(ingredients: Any = (), recipes: Any = ()) -> tuple[inv.ImportCheck, Any]:
    draft = inv.ImportDraft.model_validate(
        {"ingredients": list(ingredients), "recipes": list(recipes)}
    )
    return check(draft, CATALOG)


def wrong(answer: inv.ImportCheck) -> list[tuple[int, str, str]]:
    return [(p.row, p.field, p.code.value) for p in answer.problems]


@pytest.mark.parametrize(
    ("row", "field", "code"),
    [
        ({"name": "  "}, "name", "missing"),
        ({"name": "x" * 121}, "name", "out_of_range"),
        ({"name": "viejo"}, "name", "not_allowed"),
        ({"name": "Queso"}, "name", "unknown_ingredient"),
        ({"unit": ""}, "unit", "missing"),
        ({"unit": "caja"}, "unit", "unknown_unit"),
        ({"cost": ""}, "cost", "missing"),
        ({"cost": "1,5"}, "cost", "not_a_number"),  # a decimal comma is never guessed
        ({"cost": "NaN"}, "cost", "not_a_number"),
        ({"cost": "9" * 30}, "cost", "not_a_number"),
        ({"cost": "0"}, "cost", "out_of_range"),
        ({"cost": "0.0000001"}, "cost", "out_of_range"),
        ({"cost": "-3"}, "cost", "out_of_range"),
        ({"min_qty": "dos"}, "min_qty", "not_a_number"),
        ({"min_qty": "-1"}, "min_qty", "out_of_range"),
        ({"min_qty": "999999999999"}, "min_qty", "out_of_range"),
        ({"yield_pct": "0.8"}, "yield_pct", "out_of_range"),  # 80 % written as a fraction
        ({"yield_pct": "1"}, "yield_pct", "out_of_range"),  # 100 % written as a fraction
        ({"cost": "1000001"}, "cost", "out_of_range"),
        ({"cost": "1001", "unit": "g"}, "cost", "out_of_range"),
        ({"yield_pct": "101"}, "yield_pct", "out_of_range"),
        ({"name": "LIMON", "unit": "l"}, "unit", "other_unit"),
        ({"name": "Salsa", "unit": "l"}, "cost", "not_allowed"),
    ],
)
def test_a_wrong_ingredient(row: dict[str, Any], field: str, code: str) -> None:
    (problem,) = run([one(**row)])[0].problems
    assert (problem.sheet, problem.row, problem.field, problem.code) == (
        "ingredients", 6, field, code)  # fmt: skip
    assert problem.value == one(**row).get(field, "") and problem.message_es.endswith(".")


@pytest.mark.parametrize(
    ("row", "field", "code"),
    [
        ({"dish": ""}, "dish", "missing"),
        ({"dish": "Pozole"}, "dish", "unknown_dish"),
        ({"dish": "Agua"}, "dish", "unknown_dish"),
        ({"dish": "Sope"}, "dish", "not_allowed"),
        ({"ingredient": ""}, "ingredient", "missing"),
        ({"ingredient": "Nada"}, "ingredient", "unknown_ingredient"),
        ({"ingredient": "Viejo"}, "ingredient", "not_allowed"),
        ({"ingredient": "Adobo"}, "ingredient", "not_allowed"),
        ({"ingredient": "Queso"}, "ingredient", "unknown_ingredient"),
        ({"qty": ""}, "qty", "missing"),
        ({"qty": "poquito"}, "qty", "not_a_number"),
        ({"qty": "0"}, "qty", "out_of_range"),
        ({"qty": "1,500", "unit": "kg"}, "qty", "out_of_range"),  # 1.5 with a comma
        ({"unit": ""}, "unit", "missing"),
        ({"unit": "taza"}, "unit", "unknown_unit"),
        ({"unit": "pza"}, "unit", "other_unit"),
    ],
)
def test_a_wrong_recipe_row(row: dict[str, Any], field: str, code: str) -> None:
    answer, _ = run(recipes=[line(**row)])
    assert wrong(answer) == [(9, field, code)] and answer.problems[0].sheet == "recipes"


def test_every_problem_of_a_row_is_said_at_once() -> None:
    answer, _ = run([one(name="", unit="caja", cost="x")], [line(dish="", qty="", unit="")])
    assert wrong(answer) == [
        (6, "name", "missing"), (6, "unit", "unknown_unit"), (6, "cost", "not_a_number"),
        (9, "dish", "missing"), (9, "unit", "missing"), (9, "qty", "missing")]  # fmt: skip


def test_repeated_rows_name_the_first() -> None:
    answer, _ = run([one(), one(row=7, name=" SÁL ")], [line(), line(row=10, ingredient="limon")])
    assert wrong(answer) == [(7, "name", "repeated"), (10, "ingredient", "repeated")]
    assert "fila 6" in answer.problems[0].message_es and "fila 9" in answer.problems[1].message_es


def test_new_ingredients_go_in_base_units() -> None:
    rows = [
        one(name="Azúcar", unit="Kilos", cost="$ 1,500.50", min_qty="2", yield_pct="90%"),
        one(row=7, name="Aceite", unit="L", cost="38"),
        one(row=8, name="Huevo", unit="pieza", cost="2.5", min_qty="0"),
    ]
    answer, doc = run(rows, [line(ingredient="AZUCAR", qty="0.05", unit="kg")])
    assert (answer.problems, answer.new_ingredients, answer.recipes) == ([], 3, 1)
    assert [(i["base_unit"], i["unit_cost"], i["min_qty"], i["yield_pct"]) for i in doc.new] == [
        ("g", "1.500500", "2000.000000", "90.0000"),
        ("ml", "0.038000", None, "100.0000"),
        ("pza", "2.500000", "0.000000", "100.0000"),
    ]
    assert doc.recipes[0]["lines"] == [{"new": 1, "qty": "0.05", "unit": "kg"}]


def test_an_ingredient_you_have_offers_its_cost_and_takes_it_only_if_told() -> None:
    row = one(name="limon", cost="40", min_qty="x", yield_pct="x")  # the rest of it is not read
    answer, doc = run([row])
    assert (answer.problems, answer.changed_ingredients, doc.costs) == ([], 0, [])
    (offer,) = answer.existing
    assert (offer.name, offer.current_cost, offer.file_cost) == (
        "Limón", Decimal("0.03"), Decimal("0.04"))  # fmt: skip
    answer, doc = run([{**row, "use_file_cost": True}])
    assert doc.costs == [{"ingredient_id": str(LIMON.id), "unit_cost": "0.040000"}]
    assert (answer.changed_ingredients, len(answer.existing)) == (1, 1)
    for same in ({"cost": "30"}, {"cost": "", "unit": ""}):
        answer, doc = run([{**row, "use_file_cost": True, **same}])
        assert (answer.problems, answer.existing, doc.costs) == ([], [], [])


def test_a_difference_under_a_centavo_is_not_offered_but_is_taken_if_told() -> None:
    row = one(name="limon", cost="30.004")
    assert run([row])[0].existing == []
    answer, doc = run([{**row, "use_file_cost": True}])
    assert (answer.existing, answer.changed_ingredients) == ([], 1)
    assert doc.costs == [{"ingredient_id": str(LIMON.id), "unit_cost": "0.030004"}]


def test_a_recipe_that_would_be_replaced_is_named() -> None:
    def replaced(dish: str, qty: str) -> list[str]:
        return run(recipes=[line(dish=dish, qty=qty)])[0].replaced_recipes

    assert replaced("TACO", "10") == [] and replaced("TACO", "11") == ["Taco"]
    assert replaced("mole", "10") == ["Mole"]  # a recipe an import could not have written
    assert replaced("torta", "10") == []


def test_the_recipe_a_dish_already_has_is_not_counted() -> None:
    assert run(recipes=[line(dish="TACO", qty="0.01", unit="kg")])[0].recipes == 0
    assert run(recipes=[line(dish="Taco", qty="11")])[0].recipes == 1
    more = [line(dish="Taco", qty="10"), line(row=10, dish="Taco", ingredient="Salsa", unit="ml")]
    assert run(recipes=more)[0].recipes == 1


def test_the_approved_words() -> None:
    rows = [one(name="", unit="manojo", cost="caro", min_qty="x"), one(row=7, unit="", cost=""),
            one(row=8, name="Limón", unit="pza"), one(row=9),
            one(row=10, name="Ajo", yield_pct="1"),
            one(row=11, name="Res", cost="9999999")]  # fmt: skip
    assert [p.message_es for p in run(rows)[0].problems] == [
        "Falta el nombre.",
        "“manojo” no se puede usar. Elige kg, L o pza.",
        "“caro” no es un costo. Escribe un número, como 32.50.",
        "“x” no es una cantidad. Escribe un número o déjalo vacío.",
        "Falta cómo se mide. Elige kg, L o pza.",
        "Falta el costo. Escribe un número, como 32.50.",
        "Limón se mide en kg. Usa la misma medida.",
        "Está repetido: ya viene en la fila 7.",
        "“1” no es un rendimiento. Escribe el porcentaje, como 90, o déjalo vacío.",
        "“9999999” es mucho para un costo. Revisa el número.",
    ]


def test_names_without_plain_letters_are_not_all_the_same() -> None:
    assert run([one(name="魚"), one(row=7, name="米")])[0].problems == []
