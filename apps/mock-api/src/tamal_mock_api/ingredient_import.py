"""TM-186: ingredients and recipes from a spreadsheet, over the mock's storeroom. The rows stay
text until they are saved, so the same check answers for the file and for what was corrected."""

import io
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4
from zipfile import BadZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from openpyxl.worksheet.datavalidation import DataValidation

from tamal_contracts import inventory as inv
from tamal_contracts.catalog import MenuItem
from tamal_contracts.common import ErrorCode
from tamal_mock_api.inventory import Changes, InventoryState, _six
from tamal_mock_api.kit import ApiError, not_found

D = Decimal
Code = inv.ImportProblemCode
INGREDIENTS, RECIPES = "Insumos", "Recetas"
# Each sheet's columns, in order: the field of the row and its title.
COLUMNS = {
    INGREDIENTS: {
        "name": "Insumo",
        "unit": "Se mide en",
        "cost": "Costo sin IVA",
        "min_qty": "Queda poco si hay menos de",
        "yield_pct": "Se aprovecha ya limpio (%)",
    },
    RECIPES: {"dish": "Platillo", "ingredient": "Insumo", "qty": "Cantidad", "unit": "Se mide en"},
}
EXAMPLES = [("Jitomate", "kg", 28, 2, 95), ("Aceite vegetal", "L", 45, 1), ("Huevo", "pza", 3, 30)]
# What people write, with its base unit and how many of those it is.
UNITS = {
    **dict.fromkeys(("kg", "kgs", "kilo", "kilos", "kilogramo", "kilogramos"), ("g", 1000)),
    **dict.fromkeys(("g", "gr", "grs", "gramo", "gramos"), ("g", 1)),
    **dict.fromkeys(("l", "lt", "lts", "litro", "litros"), ("ml", 1000)),
    **dict.fromkeys(("ml", "mililitro", "mililitros"), ("ml", 1)),
    **dict.fromkeys(("pza", "pzas", "pz", "pieza", "piezas"), ("pza", 1)),
}
WIRE = {("g", 1000): "kg", ("g", 1): "g", ("ml", 1000): "l", ("ml", 1): "ml", ("pza", 1): "pza"}
BIG = {"g": "kg", "ml": "L", "pza": "pza"}
MOST = D(1_000_000_000)


def plain(text: str) -> str:
    """Names are the same whatever their case, accents and outer spaces."""
    flat = unicodedata.normalize("NFD", text)
    return "".join(c for c in flat if not unicodedata.combining(c)).lower().strip()


def number(text: str) -> Decimal | None:
    """ "$1,500" is fifteen hundred, "12,5" is twelve and a half; None when it is no number."""
    flat = re.sub(r"[$\s]", "", text)
    if re.fullmatch(r"-?\d{1,3}(,\d{3})+(\.\d+)?", flat, re.ASCII):
        flat = flat.replace(",", "")
    flat = flat.replace(",", ".")
    return D(flat) if re.fullmatch(r"-?(\d+\.?\d*|\.\d+)", flat, re.ASCII) else None


def _unit(text: str) -> tuple[str, int] | None:
    return UNITS.get(plain(text).rstrip("."))


# The file ------------------------------------------------------------------------------------


def template() -> bytes:
    book = Workbook()
    book.remove(book.worksheets[0])
    for title, columns in COLUMNS.items():
        sheet = book.create_sheet(title)
        sheet.append(list(columns.values()))
        for cell in sheet[1]:
            cell.font = Font(bold=True)
            sheet.column_dimensions[cell.column_letter].width = 28
        units = "kg,L,pza" if title == INGREDIENTS else "kg,g,L,ml,pza"
        allowed = DataValidation(type="list", formula1=f'"{units}"', allow_blank=True)
        letter = "B" if title == INGREDIENTS else "D"
        allowed.add(f"{letter}2:{letter}5001")
        sheet.add_data_validation(allowed)
    for example in EXAMPLES:
        book[INGREDIENTS].append(example)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def _text(cell: Any) -> str:
    whole = isinstance(cell, float) and cell.is_integer()
    return "" if cell is None else str(int(cell) if whole else cell).strip()[:200]


def _not_the_template() -> ApiError:
    return ApiError(
        422, ErrorCode.validation_error, "not the template",
        "Ese archivo no es la plantilla. Elige el Excel que descargaste.",
    )  # fmt: skip


def read(data: bytes) -> inv.ImportDraft:
    try:
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except (BadZipFile, KeyError, ValueError, OSError) as error:
        raise _not_the_template() from error
    rows: dict[str, list[dict[str, Any]]] = {}
    for title, columns in COLUMNS.items():
        if title not in book.sheetnames:
            raise _not_the_template()
        lines = book[title].iter_rows(values_only=True)
        heads = [plain(_text(c)) for c in next(lines, ())]
        if [plain(c) for c in columns.values()] != heads[: len(columns)]:
            raise _not_the_template()
        rows[title] = [
            {"row": n, **dict(zip(columns, texts, strict=False))}
            for n, line in enumerate(lines, 2)
            if any(texts := [_text(c) for c in line[: len(columns)]])
        ]
    if len(rows[INGREDIENTS]) > 1000 or len(rows[RECIPES]) > 5000:
        raise ApiError(
            422, ErrorCode.validation_error, "too many rows",
            "El archivo es muy grande. Súbelo en partes de hasta 1,000 insumos.",
        )  # fmt: skip
    return inv.ImportDraft.model_validate(
        {"ingredients": rows[INGREDIENTS], "recipes": rows[RECIPES]}
    )


# The check -----------------------------------------------------------------------------------


@dataclass
class Plan:
    """What the rows without a problem would save."""

    check: inv.ImportCheck
    new: dict[str, inv.IngredientCreate] = field(default_factory=dict)  # by plain name
    minimums: dict[str, Decimal] = field(default_factory=dict)
    costs: dict[UUID, Decimal] = field(default_factory=dict)
    lines: dict[UUID, list[inv.RecipeImportRow]] = field(default_factory=dict)  # by dish


class _Problems:
    def __init__(self, sheet: inv.ImportSheet) -> None:
        self.sheet = sheet
        self.found: list[inv.ImportProblem] = []

    def add(self, row: Any, name: str, code: Code, message_es: str) -> None:
        self.found.append(
            inv.ImportProblem(
                sheet=self.sheet,
                row=row.row,
                field=name,
                code=code,
                value=getattr(row, name),
                message_es=message_es,
            )
        )

    def unit(self, row: Any, options: str) -> tuple[str, int] | None:
        unit = _unit(row.unit)
        if not row.unit.strip():
            self.add(row, "unit", Code.missing, f"Falta cómo se mide. Elige {options}.")
        elif unit is None:
            say = f"“{row.unit}” no se puede usar. Elige {options}."
            self.add(row, "unit", Code.unknown_unit, say)
        return unit

    def number(
        self, row: Any, name: str, not_one: str, low: Decimal, most: Decimal, out: str
    ) -> Decimal | None:
        """None when it is empty or wrong; `low` itself is allowed."""
        text = getattr(row, name)
        value = number(text)
        if not text.strip():
            return None
        if value is None:
            self.add(row, name, Code.not_a_number, f"“{text}” {not_one}")
        elif not low <= value <= most:
            self.add(row, name, Code.out_of_range, out)
        else:
            return value
        return None


def plan(held: InventoryState, menu: Sequence[MenuItem], draft: inv.ImportDraft) -> Plan:
    have = {plain(i.name): i for i in held.listed() if i.is_active}
    dishes = {plain(m.name): m for m in menu if m.is_active}
    out = Plan(
        inv.ImportCheck(
            draft=draft, problems=[], existing=[],
            new_ingredients=0, changed_ingredients=0, recipes=0,
        )
    )  # fmt: skip
    problems = _Problems(inv.ImportSheet.ingredients)
    first: dict[str, int] = {}
    measured: dict[str, str | None] = {}  # what the file's own ingredients are measured in
    for row in draft.ingredients:
        name, before = plain(row.name), len(problems.found)
        if name in first:
            say = f"Está repetido: ya viene en la fila {first[name]}."
            problems.add(row, "name", Code.repeated, say)
            continue
        if not name:
            problems.add(row, "name", Code.missing, "Falta el nombre.")
        elif len(row.name.strip()) > 120:
            say = "El nombre es muy largo. Usa hasta 120 letras."
            problems.add(row, "name", Code.out_of_range, say)
        if name:
            first[name] = row.row
        mine = have.get(name)
        unit = problems.unit(row, "kg, L o pza")
        if mine is not None and unit is not None and unit[0] != mine.base_unit:
            say = f"{mine.name} se mide en {BIG[mine.base_unit]}. Usa la misma medida."
            problems.add(row, "unit", Code.other_unit, say)
        base, factor = unit or ("g", 1)
        if name:
            measured[name] = unit and base
        cost = None
        if mine is not None and mine.is_prepared and row.cost.strip():
            say = f"{mine.name} es una preparación. Su costo sale de su receta."
            problems.add(row, "cost", Code.not_allowed, say)
        elif row.cost.strip():
            cost = problems.number(
                row, "cost", "no es un costo. Escribe un número, como 32.50.",
                D("0.01"), MOST, "Escribe un costo mayor que 0, como 32.50.",
            )  # fmt: skip
        elif mine is None:  # one you have keeps the cost it has
            say = "Falta el costo. Escribe un número, como 32.50."
            problems.add(row, "cost", Code.missing, say)
        low = problems.number(
            row, "min_qty", "no es una cantidad. Escribe un número o déjalo vacío.",
            D(0), MOST, "Escribe una cantidad de 0 o más, o déjala vacía.",
        )  # fmt: skip
        pct = problems.number(
            row, "yield_pct", "no es un porcentaje. Escribe un número del 1 al 100.",
            D(1), D(100), "Escribe un número del 1 al 100.",
        )  # fmt: skip
        if len(problems.found) > before:
            continue
        per_base = None if cost is None else _six(cost / factor)
        if mine is None:
            out.new[name] = inv.IngredientCreate(
                name=row.name.strip(),
                base_unit=base,  # type: ignore[arg-type]  # one of UNITS'
                unit_cost=per_base,
                yield_pct=None if pct is None else pct.quantize(D("0.0001")),
            )
            if low is not None:
                out.minimums[name] = _six(low * factor)
        elif per_base is not None:
            each = 1 if mine.base_unit == "pza" else 1000
            now = mine.current_cost
            if now is not None and round(now * each, 2) == round(per_base * each, 2):
                continue  # the same to the centavo
            out.check.existing.append(
                inv.ImportExisting(
                    row=row.row,
                    ingredient_id=mine.id,
                    name=mine.name,
                    base_unit=mine.base_unit,
                    current_cost=now,
                    file_cost=per_base,
                )
            )
            if row.use_file_cost:
                out.costs[mine.id] = per_base

    lines = _Problems(inv.ImportSheet.recipes)
    seen: dict[tuple[str, str], int] = {}
    for line in draft.recipes:
        before = len(lines.found)
        dish, used = dishes.get(plain(line.dish)), plain(line.ingredient)
        if not line.dish.strip():
            lines.add(line, "dish", Code.missing, "Falta el platillo. Elígelo de tu menú.")
        elif dish is None:
            say = f"“{line.dish}” no está en tu menú. Elige un platillo."
            lines.add(line, "dish", Code.unknown_dish, say)
        if not used:
            lines.add(line, "ingredient", Code.missing, "Falta el insumo. Elígelo de la lista.")
        elif used not in have and used not in measured:
            say = f"“{line.ingredient}” no está en tus insumos. Elige uno."
            lines.add(line, "ingredient", Code.unknown_ingredient, say)
        elif dish is not None:
            pair = (plain(line.dish), used)
            if pair in seen:
                say = f"Está repetido: ya viene en la fila {seen[pair]}."
                lines.add(line, "ingredient", Code.repeated, say)
                continue
            seen[pair] = line.row
        if not line.qty.strip():
            lines.add(line, "qty", Code.missing, "Falta la cantidad. Escribe cuánto lleva.")
        lines.number(
            line, "qty", "no es una cantidad. Escribe un número, como 60.",
            D("0.000001"), MOST, "Escribe una cantidad mayor que 0.",
        )  # fmt: skip
        unit = lines.unit(line, "kg, g, L, ml o pza")
        base_unit = have[used].base_unit if used in have else measured.get(used)
        if unit is not None and base_unit is not None and unit[0] != base_unit:
            say = f"{line.ingredient.strip()} se mide en {BIG[base_unit]}. Usa la misma medida."
            lines.add(line, "unit", Code.other_unit, say)
        if len(lines.found) == before and dish is not None:
            out.lines.setdefault(dish.id, []).append(line)

    out.check.problems = [*problems.found, *lines.found]
    out.check.new_ingredients = len(out.new)
    out.check.changed_ingredients = len(out.costs)
    out.check.recipes = len(out.lines)
    return out


# Save and undo -------------------------------------------------------------------------------


def save(
    held: InventoryState, menu: Sequence[MenuItem], body: inv.ImportCreate, key: str | None
) -> inv.ImportResult:
    if key is not None and key in held.import_keys:
        return held.import_keys[key]
    todo = plan(held, menu, body.draft)
    if todo.check.problems:
        raise ApiError(
            422, ErrorCode.validation_error, "rows with problems",
            "Todavía hay filas por corregir. No se guardó nada.",
        )  # fmt: skip
    ingredients, recipes = dict(held.ingredients), dict(held.recipes)
    for name, new in todo.new.items():
        if name in todo.minimums:
            level = inv.StockLevel(location_id=body.location_id, min_qty=todo.minimums[name])
            new = new.model_copy(update={"levels": [level]})
        held.create(new)
    for id, cost in todo.costs.items():
        held.ingredients[id] = held.ingredients[id].model_copy(update={"current_cost": cost})
    ids = {plain(i.name): i.id for i in held.raw() if i.is_active}
    names = {m.id: m.name for m in menu}
    for dish, rows in todo.lines.items():
        held.save_recipe(
            inv.RecipeUpsert(
                target_kind=inv.RecipeTargetKind.menu_item,
                target_id=dish,
                yield_qty=D(1),
                lines=[
                    inv.RecipeLineInput(
                        ingredient_id=ids[plain(r.ingredient)],
                        qty=_six(number(r.qty) or D(0)),
                        unit=WIRE[_unit(r.unit) or ("g", 1)],
                    )
                    for r in rows
                ],
            ),
            names[dish],
        )
    made = inv.ImportResult(
        id=uuid4(),
        new_ingredients=todo.check.new_ingredients,
        changed_ingredients=todo.check.changed_ingredients,
        recipes=todo.check.recipes,
    )
    held.imports[made.id] = (
        _changes(ingredients, held.ingredients),
        _changes(recipes, held.recipes),
    )
    if key is not None:
        held.import_keys[key] = made
    return made


def _changes[T](before: dict[UUID, T], after: dict[UUID, T]) -> Changes[T]:
    """What each thing the import touched was (None: it made it) and what it left."""
    return {id: (before.get(id), now) for id, now in after.items() if before.get(id) is not now}


def _put_back[T](held: dict[UUID, T], changes: Changes[T]) -> None:
    for id, (before, _) in changes.items():
        if before is None:
            del held[id]
        else:
            held[id] = before


def undo(held: InventoryState, id: UUID) -> None:
    if id not in held.imports:
        raise not_found("import")
    ingredients, recipes = held.imports[id]
    made = {key for key, (before, _) in ingredients.items() if before is None}
    if (
        any(held.ingredients.get(key) != left for key, (_, left) in ingredients.items())
        or any(held.recipes.get(key) != left for key, (_, left) in recipes.items())
        or any(m.ingredient_id in made for m in held.movements)
        or any(
            line.ingredient_id in made
            for key, recipe in held.recipes.items()
            if key not in recipes
            for line in recipe.lines
        )
    ):
        raise ApiError(
            409, ErrorCode.conflict, "something of the import was used",
            "Ya usaste algo de esta importación, por eso no se puede deshacer.",
        )  # fmt: skip
    _put_back(held.ingredients, ingredients)
    _put_back(held.recipes, recipes)
    del held.imports[id]
