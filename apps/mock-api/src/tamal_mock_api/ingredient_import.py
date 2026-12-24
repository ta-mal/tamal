"""TM-186: ingredients and recipes from a spreadsheet, over the mock's storeroom. The template, the
codes and the words are the API's (`mermia_api.ingestion.inventory_sheet`,
`mermia_api.v1.ingredient_import`); `test_ingredient_import.py` runs both and compares them."""

import io
import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from openpyxl.worksheet.datavalidation import DataValidation

from tamal_contracts import inventory as inv
from tamal_contracts.catalog import MenuItem
from tamal_contracts.common import BaseUnit, ErrorCode
from tamal_mock_api.inventory import Changes, InventoryState, _six
from tamal_mock_api.kit import ApiError, not_found

D = Decimal
Code = inv.ImportProblemCode
INGREDIENTS, RECIPES, LISTS = "Insumos", "Recetas", "Listas"
# Each sheet's columns, in order: the title and the field of the row.
COLUMNS = {
    INGREDIENTS: {
        "Insumo": "name",
        "Se mide en": "unit",
        "Costo sin IVA": "cost",
        "Mínimo": "min_qty",
        "Rendimiento %": "yield_pct",
    },
    RECIPES: {"Platillo": "dish", "Insumo": "ingredient", "Cantidad": "qty", "Unidad": "unit"},
}
MOST = {INGREDIENTS: 1000, RECIPES: 5000}
EXAMPLE = "Ejemplo:"
_LAST_NOTE = (
    "Unidades: kg (kilo), g (gramo), l (litro), ml (mililitro) o pza (pieza). Las filas que "
    "empiezan con «Ejemplo:» no se importan: bórralas o escribe encima."
)
NOTES = {
    INGREDIENTS: (
        "Escribe un insumo por fila. El costo es por la unidad que elijas, sin IVA: si se mide en "
        "kg, lo que cuesta un kilo.",
        "Mínimo: con cuánto quieres que te avisemos; puede ir vacío. Rendimiento: cuánto "
        "aprovechas después de limpiar, en porcentaje, como 90; vacío es 100.",
        _LAST_NOTE,
    ),
    RECIPES: (
        "Escribe una fila por cada insumo de cada platillo, repitiendo el nombre del platillo. La "
        "cantidad es para una porción.",
        "El platillo debe estar en tu menú, y el insumo en la hoja Insumos o ya dado de alta en "
        "Tamal.",
        _LAST_NOTE,
    ),
}
EXAMPLES: dict[str, tuple[tuple[Any, ...], ...]] = {
    INGREDIENTS: (
        (f"{EXAMPLE} Jitomate", "kg", 22.5, 5, 90),
        (f"{EXAMPLE} Aceite", "l", 38, 2, None),
        (f"{EXAMPLE} Bolillo", "pza", 3, 20, None),
    ),
    RECIPES: (
        (f"{EXAMPLE} Torta", "Jitomate", 60, "g"),
        (f"{EXAMPLE} Torta", "Aceite", 10, "ml"),
        (f"{EXAMPLE} Torta", "Bolillo", 1, "pza"),
    ),
}
# What people write, with its base unit and how many of those it is.
UNITS = {
    **dict.fromkeys(("kg", "kgs", "kilo", "kilos", "kilogramo", "kilogramos"), ("g", 1000)),
    **dict.fromkeys(("g", "gr", "grs", "gramo", "gramos"), ("g", 1)),
    **dict.fromkeys(("l", "lt", "lts", "litro", "litros"), ("ml", 1000)),
    **dict.fromkeys(("ml", "mililitro", "mililitros"), ("ml", 1)),
    **dict.fromkeys(("pza", "pzas", "pz", "pieza", "piezas"), ("pza", 1)),
}
WIRE = {("g", 1000): "kg", ("g", 1): "g", ("ml", 1000): "l", ("ml", 1): "ml", ("pza", 1): "pza"}
USUAL = {"g": ("kg", 1000), "ml": ("L", 1000), "pza": ("pza", 1)}
TOO_MUCH = {"g": D(10) ** 6, "ml": D(10) ** 6, "pza": D(1000)}  # for one portion
COST_ES = "Escribe un número, como 32.50."
QTY_ES = "Escribe un número, como 0.5."


def plain(text: str) -> str:
    """Names are the same whatever their case, accents, parentheses and spaces."""
    flat = unicodedata.normalize("NFKD", text)
    flat = "".join(c for c in flat if not unicodedata.combining(c)).lower()
    return " ".join(re.sub(r"[()]", " ", flat).split())


def number(text: str, around: str = "") -> Decimal | None:
    """ "1,500" is fifteen hundred; None when it is no number. `around` ("$", "%") is taken off."""
    flat = text.strip().strip(around + " ")
    if re.fullmatch(r"-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?", flat, re.ASCII):
        flat = flat.replace(",", "")
    return D(flat) if re.fullmatch(r"-?(\d+\.?\d*|\.\d+)", flat, re.ASCII) else None


def _unit(text: str) -> tuple[str, int] | None:
    return UNITS.get(plain(text).rstrip("."))


def _short(text: str) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= 40 else flat[:39] + "…"


# The file ------------------------------------------------------------------------------------


def template(dishes: Sequence[str]) -> bytes:
    """`dishes`: the menu's names, for the dropdown."""
    book = Workbook()
    book.remove(book.worksheets[0])
    for title, columns in COLUMNS.items():
        sheet = book.create_sheet(title)
        sheet.append([f"Tamal · {title}"])
        for note in NOTES[title]:
            sheet.append([note])
        sheet.append(list(columns))
        for cell in sheet[5]:
            cell.font = Font(bold=True)
            sheet.column_dimensions[cell.column_letter].width = 28
        for example in EXAMPLES[title]:
            sheet.append(example)
        last = 5 + MOST[title]
        lists = {"B" if title == INGREDIENTS else "D": '"kg,g,l,ml,pza"'}
        if title == RECIPES:
            lists |= {
                "A": f"{LISTS}!$A$1:$A${len(dishes)}",
                "B": f"{INGREDIENTS}!$A$6:$A${5 + MOST[INGREDIENTS]}",
            }
        for column, source in lists.items():
            options = DataValidation(type="list", formula1=source, errorStyle="warning")
            options.add(f"{column}6:{column}{last}")
            sheet.add_data_validation(options)
    menu = book.create_sheet(LISTS)
    for dish in dishes:
        menu.append([dish])
    menu.sheet_state = "hidden"
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def _text(cell: Any, name: str) -> str:
    """As the person sees it: 0.1 and not 0.1000000001, and a yield typed "80%" is 80."""
    value = cell.value
    if isinstance(value, int | float) and not isinstance(value, bool):
        exact = D(f"{value:.15g}")
        if name == "yield_pct" and "%" in (cell.number_format or ""):
            exact *= 100
        return f"{exact.normalize():f}"
    return "" if value is None else " ".join(str(value).split())[:200]


def _refused(message: str, message_es: str) -> ApiError:
    return ApiError(422, ErrorCode.validation_error, message, message_es)


def _not_the_template() -> ApiError:
    return _refused(
        "not the template", "Ese archivo no es la plantilla. Elige el Excel que descargaste."
    )


def _rows(sheet: Any, title: str) -> list[dict[str, Any]]:
    at: dict[str, int] = {}
    rows = []
    for n, line in enumerate(sheet.iter_rows(max_col=50), 1):
        if not at:
            titles = [plain(str(c.value or "")) for c in line]
            if all(plain(t) in titles for t in COLUMNS[title]):
                at = {name: titles.index(plain(t)) for t, name in COLUMNS[title].items()}
            elif n == 10:
                break
            continue
        got = {name: _text(line[i], name) if i < len(line) else "" for name, i in at.items()}
        if any(got.values()) and not plain(next(iter(got.values()))).startswith(plain(EXAMPLE)):
            rows.append({"row": n, **got})
    if not at:
        raise _not_the_template()
    if len(rows) > MOST[title]:
        raise _refused(
            "too many rows",
            f"La hoja «{title}» trae más de {MOST[title]:,} filas. Divídela en dos archivos.",
        )
    return rows


def read(data: bytes) -> inv.ImportDraft:
    try:
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        names = {plain(name): name for name in book.sheetnames}
        found = {t: _rows(book[names[plain(t)]], t) for t in COLUMNS if plain(t) in names}
    except ApiError:
        raise
    except Exception as error:  # zip, XML or openpyxl errors, also while the rows are read
        raise _not_the_template() from error
    if not found:
        raise _not_the_template()
    if not any(found.values()):
        raise _refused(
            "no rows", "El archivo no trae insumos. Llena la plantilla y súbela otra vez."
        )
    return inv.ImportDraft.model_validate(
        {"ingredients": found.get(INGREDIENTS, []), "recipes": found.get(RECIPES, [])}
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

    def unit(self, row: Any, base: str | None, name: str) -> tuple[str, int] | None:
        """None when it is wrong; it measures what `base` does, if given."""
        mine = self.sheet is inv.ImportSheet.ingredients
        choose = "Elige kg, L o pza." if mine else "Elige g, ml, kg, L o pza."
        unit = _unit(row.unit)
        if not row.unit.strip():
            self.add(row, "unit", Code.missing, f"Falta cómo se mide. {choose}")
        elif unit is None:
            say = f"“{_short(row.unit)}” no se puede usar. {choose}"
            self.add(row, "unit", Code.unknown_unit, say)
        elif base is not None and unit[0] != base:
            say = f"{_short(name)} se mide en {USUAL[base][0]}. Usa la misma medida."
            self.add(row, "unit", Code.other_unit, say)
        else:
            return unit
        return None

    def number(self, row: Any, name: str, not_one: str, around: str = "") -> Decimal | None:
        text = getattr(row, name)
        value = number(text, around)
        if value is None:
            self.add(row, name, Code.not_a_number, f"“{_short(text)}” no es {not_one}")
        return value


def _cents(cost: Decimal | None, base: str) -> Decimal | None:
    """As the app shows it: per kg, L or pza, to the centavo."""
    return None if cost is None else round(cost * USUAL[base][1], 2)


def plan(held: InventoryState, menu: Sequence[MenuItem], draft: inv.ImportDraft) -> Plan:
    have = {plain(i.name): i for i in held.listed() if i.is_active}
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
        name = plain(row.name)
        if name in first:
            say = f"Está repetido: ya viene en la fila {first[name]}."
            problems.add(row, "name", Code.repeated, say)
            continue
        if not name:
            problems.add(row, "name", Code.missing, "Falta el nombre.")
        elif len(row.name.strip()) > 120:
            say = "El nombre es muy largo. Usa 120 letras o menos."
            problems.add(row, "name", Code.out_of_range, say)
        else:
            first[name] = row.row
            if name in have:
                _known(out, problems, row, have[name])
                continue
        measured[name] = _new(out, problems, row, name)

    lines = _Problems(inv.ImportSheet.recipes)
    dishes: dict[str, list[MenuItem]] = {}
    for item in menu:
        if item.is_active:
            dishes.setdefault(plain(item.name), []).append(item)
    seen: dict[tuple[str, str], int] = {}
    for line in draft.recipes:
        before = len(lines.found)
        same = dishes.get(plain(line.dish), [])
        if not line.dish.strip():
            lines.add(line, "dish", Code.missing, "Falta el platillo.")
        elif not same:
            say = f"{_short(line.dish)} no está en tu menú. Elige un platillo."
            lines.add(line, "dish", Code.unknown_dish, say)
        elif len(same) > 1:
            say = f"Tienes {len(same)} platillos que se llaman {_short(line.dish)}. "
            lines.add(line, "dish", Code.unknown_dish, say + "Cambia el nombre de uno.")
        _line(lines, line, have, measured, seen)
        if len(lines.found) == before:
            out.lines.setdefault(same[0].id, []).append(line)

    for id in [id for id, rows in out.lines.items() if _has(held, id, rows, have)]:
        del out.lines[id]
    out.check.problems = [*problems.found, *lines.found]
    out.check.new_ingredients = len(out.new)
    out.check.changed_ingredients = len(out.costs)
    out.check.recipes = len(out.lines)
    out.check.replaced_recipes = [
        next(m.name for m in menu if m.id == id) for id in out.lines if id in held.recipes
    ]
    return out


def _known(
    out: Plan, problems: _Problems, row: inv.IngredientImportRow, mine: inv.Ingredient
) -> None:
    """An ingredient you already have: only the cost of its row counts."""
    if not row.cost.strip():
        return
    if mine.is_prepared:
        say = f"{_short(mine.name)} es una preparación. Su costo sale de su receta: déjalo vacío."
        problems.add(row, "cost", Code.not_allowed, say)
        return
    cost = _cost(problems, row, problems.unit(row, mine.base_unit, mine.name))
    base, now = mine.base_unit, mine.current_cost
    if cost is None or cost == now:
        return
    if _cents(cost, base) != _cents(now, base):  # else both read the same
        out.check.existing.append(
            inv.ImportExisting(
                row=row.row,
                ingredient_id=mine.id,
                name=mine.name,
                base_unit=base,
                current_cost=now,
                file_cost=cost,
            )
        )
    if row.use_file_cost:
        out.costs[mine.id] = cost


def _cost(
    problems: _Problems, row: inv.IngredientImportRow, unit: tuple[str, int] | None
) -> Decimal | None:
    """Per base unit."""
    cost = problems.number(row, "cost", f"un costo. {COST_ES}", "$")
    if cost is None or unit is None:
        return None
    per_base = _six(cost / unit[1])
    if 0 < per_base * USUAL[unit[0]][1] <= 1_000_000:
        return per_base
    say = f"“{_short(row.cost)}” no es un costo. {COST_ES}"
    if per_base > 0:
        say = f"“{_short(row.cost)}” es mucho para un costo. Revisa el número."
    problems.add(row, "cost", Code.out_of_range, say)
    return None


def _new(out: Plan, problems: _Problems, row: inv.IngredientImportRow, name: str) -> str | None:
    """Answers its base unit, when it is known."""
    before = len(problems.found)
    unit = problems.unit(row, None, row.name)
    cost = low = None
    pct = D(100)
    if row.cost.strip():
        cost = _cost(problems, row, unit)
    else:
        problems.add(row, "cost", Code.missing, f"Falta el costo. {COST_ES}")
    if row.min_qty.strip():
        not_one = "una cantidad. Escribe un número o déjalo vacío."
        least = problems.number(row, "min_qty", not_one)
        if least is not None and unit is not None:
            low = _six(least * unit[1])
            if not 0 <= low < D(10) ** 12:
                say = f"“{_short(row.min_qty)}” no es {not_one}"
                problems.add(row, "min_qty", Code.out_of_range, say)
    if row.yield_pct.strip():
        not_one = "un rendimiento. Escribe el porcentaje, como 90, o déjalo vacío."
        got = problems.number(row, "yield_pct", not_one, "%")
        if got is not None and not 1 < got <= 100:  # 1 is a column of fractions
            say = f"“{_short(row.yield_pct)}” no es {not_one}"
            problems.add(row, "yield_pct", Code.out_of_range, say)
        pct = got or pct
    if len(problems.found) == before and unit is not None and 0 < len(name) <= 120:
        out.new[name] = inv.IngredientCreate(
            name=row.name.strip(),
            base_unit=BaseUnit(unit[0]),
            unit_cost=cost,
            yield_pct=pct.quantize(D("0.0001")),
        )
        if low is not None:
            out.minimums[name] = low
    return unit and unit[0]


def _line(
    lines: _Problems,
    line: inv.RecipeImportRow,
    have: dict[str, inv.Ingredient],
    measured: dict[str, str | None],
    seen: dict[tuple[str, str], int],
) -> None:
    used = plain(line.ingredient)
    base: str | None = None
    pair = (plain(line.dish), used)
    if not used:
        lines.add(line, "ingredient", Code.missing, "Falta el insumo.")
    elif pair[0] and pair in seen:
        say = f"Está repetido: ya viene en la fila {seen[pair]}."
        lines.add(line, "ingredient", Code.repeated, say)
    elif used in have:
        base = have[used].base_unit
    elif used in measured:
        base = measured[used]
    else:
        say = f"{_short(line.ingredient)} no está en tus insumos. Agrégalo o elige otro."
        lines.add(line, "ingredient", Code.unknown_ingredient, say)
    if used:
        seen.setdefault(pair, line.row)
    unit = lines.unit(line, base, line.ingredient)
    if not line.qty.strip():
        lines.add(line, "qty", Code.missing, f"Falta la cantidad. {QTY_ES}")
        return
    qty = lines.number(line, "qty", f"una cantidad. {QTY_ES}")
    if qty is None:
        return
    if qty <= 0:
        say = f"“{_short(line.qty)}” no es una cantidad. {QTY_ES}"
        lines.add(line, "qty", Code.out_of_range, say)
    elif unit is not None and not 0 < _six(qty * unit[1]) < TOO_MUCH[unit[0]]:
        say = f"{_short(line.qty)} {_short(line.unit)} no parece de una porción. "
        lines.add(line, "qty", Code.out_of_range, say + "Revisa la cantidad.")


def _has(
    held: InventoryState,
    dish: UUID,
    rows: Sequence[inv.RecipeImportRow],
    have: dict[str, inv.Ingredient],
) -> bool:
    """The dish already has this very recipe."""
    now = held.recipes.get(dish)
    if now is None or now.yield_qty != 1 or any(x.yield_override_pct for x in now.lines):
        return False
    new = []
    for r in rows:
        unit, mine = _unit(r.unit), have.get(plain(r.ingredient))
        if unit is None or mine is None:
            return False
        new.append((mine.id, _six((number(r.qty) or D(0)) * unit[1])))
    return sorted(new) == sorted((x.ingredient_id, x.qty_base) for x in now.lines)


# Save and undo -------------------------------------------------------------------------------


def save(
    held: InventoryState, menu: Sequence[MenuItem], body: inv.ImportCreate, key: str | None
) -> inv.ImportResult:
    if key is not None and key in held.import_keys:
        return held.import_keys[key]
    todo = plan(held, menu, body.draft)
    if not body.draft.ingredients and not body.draft.recipes:
        raise _refused("no rows", "No hay nada que importar.")
    if n := len(todo.check.problems):
        raise _refused(
            "rows with problems",
            f"{'Falta' if n == 1 else 'Faltan'} {n} {'dato' if n == 1 else 'datos'} por "
            "corregir. No se guardó nada.",
        )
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
            "Ya usaste o cambiaste algo de esta importación (una venta, existencias, un costo o "
            "una receta). Ya no se puede deshacer.",
        )  # fmt: skip
    _put_back(held.ingredients, ingredients)
    _put_back(held.recipes, recipes)
    del held.imports[id]
