"""TM-186: importing ingredients and recipes from a spreadsheet, for real over the mock's state."""

import io
from decimal import Decimal
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook

from tamal_contracts import inventory as inv
from tamal_mock_api import demo
from tamal_mock_api import ingredient_import as sheet
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
DISH = next(m for m in demo.ITEM.values() if m.id in demo.RECIPE_OF)
JITOMATE = next(i for i in demo.INGREDIENTS if i.name == "Jitomate")
SALSA = next(i for i in demo.INGREDIENTS if i.is_prepared)


class Room:
    """A storeroom of its own."""

    def __init__(self) -> None:
        self.headers = {"X-Mock-Scope": uuid4().hex, "Authorization": "Bearer mock-owner"}

    def call(self, method: str, path: str, status: int = 200, **kw: Any) -> Any:
        headers = {**self.headers, **kw.pop("headers", {})}
        answer = client.request(method, f"/v1{path}", headers=headers, **kw)
        assert answer.status_code == status, answer.text
        return answer.json() if answer.content else None

    def ingredients(self) -> dict[str, Any]:
        rows = self.call("GET", "/ingredients?limit=200")["items"]
        return {r["name"]: r for r in rows}

    def recipe(self) -> Any:
        return self.call("GET", f"/recipes?target_id={DISH.id}")["items"][0]

    def check(self, ingredients: Any = (), recipes: Any = ()) -> Any:
        return self.call("POST", "/ingredients/import/check", json=_draft(ingredients, recipes))

    def save(self, ingredients: Any = (), recipes: Any = (), status: int = 201, **kw: Any) -> Any:
        body = {"location_id": LOC, "draft": _draft(ingredients, recipes)}
        return self.call("POST", "/ingredients/import", status, json=body, **kw)


def _draft(ingredients: Any, recipes: Any) -> dict[str, Any]:
    return {
        "ingredients": [{"row": n, **r} for n, r in enumerate(ingredients, 2)],
        "recipes": [{"row": n, **r} for n, r in enumerate(recipes, 2)],
    }


def _new(name: str = "Achiote", **changes: Any) -> dict[str, Any]:
    return {"name": name, "unit": "kg", "cost": "95", **changes}


def _line(**changes: Any) -> dict[str, Any]:
    return {"dish": DISH.name, "ingredient": "Jitomate", "qty": "60", "unit": "g", **changes}


def _file(book: Workbook) -> dict[str, Any]:
    out = io.BytesIO()
    book.save(out)
    return {"file": ("insumos.xlsx", out.getvalue())}


@pytest.fixture
def room() -> Room:
    return Room()


def _fill(data: bytes) -> bytes:
    """A template with its examples left, as a person fills it."""
    book = load_workbook(io.BytesIO(data))
    assert book.sheetnames == ["Insumos", "Recetas", "Listas"]
    assert book["Insumos"]["A5"].value == "Insumo"
    book["Insumos"].append(["Achiote", "kilo", 95.5, "1,500", 0.8])
    book["Insumos"]["E9"].number_format = "0%"
    book["Recetas"].append([DISH.name, "Achiote", 5, "g"])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def test_a_filled_template_leaves_out_its_examples(room: Room) -> None:
    answer = client.get("/v1/ingredients/import/template", headers=room.headers)
    assert answer.status_code == 200 and "spreadsheetml" in answer.headers["content-type"]
    files = {"file": ("insumos.xlsx", _fill(answer.content))}
    read = room.call("POST", "/ingredients/import/read", files=files)
    assert read["problems"] == []
    assert read["draft"]["ingredients"] == [
        {
            "row": 9, "name": "Achiote", "unit": "kilo", "cost": "95.5", "min_qty": "1,500",
            "yield_pct": "80", "use_file_cost": False,
        }
    ]  # fmt: skip
    assert [r["row"] for r in read["draft"]["recipes"]] == [9]
    assert (read["new_ingredients"], read["recipes"]) == (1, 1)
    assert "Achiote" not in room.ingredients()  # nothing is saved


def test_a_file_that_is_not_the_template(room: Room) -> None:
    for files in ({"file": ("menu.pdf", b"%PDF-1.7")}, _file(Workbook())):
        said = room.call("POST", "/ingredients/import/read", 422, files=files)["error"]
        assert said["message_es"].startswith("Ese archivo no es la plantilla.")
    empty = {"file": ("insumos.xlsx", sheet.template(["Torta"]))}
    said = room.call("POST", "/ingredients/import/read", 422, files=empty)["error"]
    assert said["message_es"].startswith("El archivo no trae insumos.")


def test_the_api_and_the_mock_read_each_others_template() -> None:
    real = pytest.importorskip("mermia_api.ingestion.inventory_sheet")
    dishes = [DISH.name, "Torta"]
    for data in (_fill(sheet.template(dishes)), _fill(real.template(dishes))):
        draft = sheet.read(data)
        assert [r.name for r in draft.ingredients] == ["Achiote"]
        assert real.read(data) == draft
    rows = [
        [
            [c.value for c in line if c.value is not None]
            for line in load_workbook(io.BytesIO(data))[name].iter_rows()
        ]
        for name in ("Insumos", "Recetas")
        for data in (sheet.template(dishes), real.template(dishes))
    ]
    assert rows[0] == rows[1] and rows[2] == rows[3]


INGREDIENT_ROWS = [
    _new(""),
    _new("Epazote", unit="manojo"),
    _new("Laurel", unit="", cost=""),
    _new("Clavo", cost="dos", min_qty="poco", yield_pct="120"),
    _new("Anís", cost="$0", min_qty="-1", yield_pct="mucho"),
    _new("  EPAZOTE "),
    _new("jitomate", unit="pza"),
    _new(SALSA.name, cost="30"),
    _new("x" * 121),
    _new("Ajo", cost="90"),
    _new("Arroz", cost="", unit="", min_qty="nada"),
    _new("Trufa", cost="1000001"),
    _new("Papa", cost="1,200.50", yield_pct="50%", use_file_cost=True),
    _new("Romero", cost="12,5", yield_pct="1"),
]
RECIPE_ROWS = [
    _line(dish="Pozole"),
    _line(dish="", ingredient=""),
    _line(ingredient="Unicornio", qty="x"),
    _line(ingredient="Cilantro", qty="0", unit="ml"),
    _line(ingredient="epazote", unit="pza"),
    _line(ingredient="laurel", qty="", unit=""),
    _line(),
    _line(dish=DISH.name.upper(), ingredient=" Jitomáte"),
    _line(ingredient="Ajo", qty="1,500", unit="kilos"),
    _line(ingredient="Papa", unit="cda"),
]


def test_what_is_wrong_is_what_the_api_says(room: Room) -> None:
    real = pytest.importorskip("mermia_api.v1.ingredient_import")
    said = room.check(INGREDIENT_ROWS, RECIPE_ROWS)
    known = {
        real._key(i.name): [
            real.Known(i.id, i.name, i.base_unit.value, i.is_prepared, cost=i.current_cost)
        ]
        for i in demo.INGREDIENTS
    }
    dishes = {real._key(m.name): [real.Dish(m.id, m.name)] for m in demo.MENU_ITEMS}
    draft = inv.ImportDraft.model_validate(_draft(INGREDIENT_ROWS, RECIPE_ROWS))
    answer = real.check(draft, real.Catalog(known, dishes))[0].model_dump(mode="json")
    key = ("sheet", "row", "field", "code", "value", "message_es")

    def every(check: Any) -> list[tuple[Any, ...]]:
        return sorted(tuple(p[k] for k in key) for p in check["problems"])

    assert every(said) == every(answer)
    assert len({(p["sheet"], p["field"], p["code"]) for p in said["problems"]}) == 25
    assert [(e["row"], Decimal(e["file_cost"])) for e in said["existing"]] == [
        (e["row"], Decimal(e["file_cost"])) for e in answer["existing"]
    ]


def test_a_recipe_the_dish_already_has_is_not_written_again(room: Room) -> None:
    room.save([], [_line()])
    same = room.check([], [_line(qty="0.06", unit="kg")])
    assert (same["recipes"], same["replaced_recipes"]) == (0, [])
    other = room.check([], [_line(dish=DISH.name.upper(), qty="61")])
    assert (other["recipes"], other["replaced_recipes"]) == (1, [DISH.name])


@pytest.mark.parametrize(
    ("text", "value"),
    [
        ("1,500", "1500"), ("$1,200.50", "1200.50"), ("12,5", None), ("0,500", None),
        (" 32.50 ", "32.50"), (".5", "0.5"), ("-1", "-1"), ("dos", None), ("1.2.3", None),
        ("NaN", None), ("", None),
    ],
)  # fmt: skip
def test_numbers_as_people_write_them(text: str, value: str | None) -> None:
    assert sheet.number(text, "$") == (None if value is None else Decimal(value))


def test_an_ingredient_you_have_keeps_everything_but_the_cost_you_choose(room: Room) -> None:
    row = {"name": "JITOMATE ", "unit": "kg", "cost": "31", "min_qty": "9", "yield_pct": "50"}
    said = room.check([row, _new("Ajo", cost="90"), {"name": "Arroz", "unit": "kg"}])
    assert said["problems"] == []
    assert [(e["row"], e["name"]) for e in said["existing"]] == [(2, "Jitomate")]
    assert Decimal(said["existing"][0]["current_cost"]) == Decimal("0.028")
    assert Decimal(said["existing"][0]["file_cost"]) == Decimal("0.031")
    assert (said["new_ingredients"], said["changed_ingredients"]) == (0, 0)

    was = room.ingredients()
    assert room.save([row])["changed_ingredients"] == 0
    assert room.ingredients() == was
    made = room.save([{**row, "use_file_cost": True}])
    assert made["changed_ingredients"] == 1
    now = room.ingredients()["Jitomate"]
    assert Decimal(now["current_cost"]) == Decimal("0.031")
    assert {**now, "current_cost": was["Jitomate"]["current_cost"]} == was["Jitomate"]
    room.call("DELETE", f"/ingredients/import/{made['id']}", 204)
    assert room.ingredients() == was


def test_ingredients_and_recipes_saved_and_undone(room: Room) -> None:
    was, recipe = room.ingredients(), room.recipe()
    rows = [_new("Achiote", min_qty="1.5", yield_pct="80"), _new("Bolsa", unit="pzas", cost="1.20")]
    lines = [_line(ingredient="achiote", qty="5"), _line(qty="0.06", unit="kilos")]
    key = {"Idempotency-Key": uuid4().hex}
    made = room.save(rows, lines, headers=key)
    assert room.save(rows, lines, headers=key) == made  # a retry
    assert (made["new_ingredients"], made["recipes"]) == (2, 1)
    now = room.ingredients()
    assert len(now) == len(was) + 2
    achiote = now["Achiote"]
    assert Decimal(achiote["current_cost"]) == Decimal("0.095") and achiote["base_unit"] == "g"
    assert Decimal(achiote["levels"][0]["min_qty"]) == 1500
    assert Decimal(achiote["yield_pct"]) == 80
    assert [Decimal(x["qty_base"]) for x in room.recipe()["lines"]] == [5, 60]

    room.call("DELETE", f"/ingredients/import/{made['id']}", 204)
    assert room.ingredients() == was
    assert room.recipe() == recipe
    room.call("DELETE", f"/ingredients/import/{made['id']}", 404)


def test_with_a_problem_left_nothing_is_saved(room: Room) -> None:
    was = room.ingredients()
    room.save([_new("Achiote"), _new("Epazote", unit="manojo")], status=422)
    assert room.ingredients() == was


def test_what_was_used_is_not_undone(room: Room) -> None:
    made = room.save([_new("Achiote")])
    achiote = room.ingredients()["Achiote"]["id"]
    body = {"location_id": LOC, "ingredient_id": achiote, "qty": "1", "unit": "kg", "paid": 100}
    room.call("POST", "/inventory/receipts", 201, json={**body, "includes_iva": False})
    room.call("DELETE", f"/ingredients/import/{made['id']}", 409)

    made = room.save([_new("Clavo")])
    room.save([], [_line(ingredient="Clavo")])
    room.call("DELETE", f"/ingredients/import/{made['id']}", 409)
