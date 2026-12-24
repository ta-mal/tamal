"""TM-186: the spreadsheet that fills a restaurant's storeroom: the template Tamal gives and the
reader of what comes back.

- "Insumos": one ingredient per row. "Recetas": one ingredient of one dish per row, per portion.
  "Listas" is hidden: the menu's dish names, for the dropdown.
- The template's examples start with "Ejemplo:" in their first column and the reader leaves out
  every row that does, so one nobody touched is never imported; writing a real name there makes
  it a row like any other.
- `read` answers text, not yet valid: `v1/ingredient_import.py` says what is wrong in it.
"""

import io
import json
import subprocess
import sys
import threading
import zipfile
from collections.abc import Iterator, Sequence
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.worksheet import Worksheet

from tamal_contracts import inventory as inv

from .errors import MalformedReport, ReportError, UnreadableFile
from .safe_text import clean
from .templates.recetas import _append
from .xlsx import MAX_COLS, norm, number, open_workbook

INGREDIENTS, RECIPES, LISTS = "Insumos", "Recetas", "Listas"
# Column -> field of the contract's row, in the template's order.
INGREDIENT_COLUMNS = {
    "Insumo": "name",
    "Se mide en": "unit",
    "Costo sin IVA": "cost",
    "Mínimo": "min_qty",
    "Rendimiento %": "yield_pct",
}
RECIPE_COLUMNS = {
    "Platillo": "dish",
    "Insumo": "ingredient",
    "Cantidad": "qty",
    "Unidad": "unit",
}
MAX_INGREDIENTS, MAX_RECIPE_ROWS = 1000, 5000  # the contract's ImportDraft
UNITS = "kg,g,l,ml,pza"
EXAMPLE = "Ejemplo:"
HEADER_WITHIN = 10  # the header is one of the first rows
EXCEL_ROWS = 1_048_576  # a file can declare a row further away; reading stops here
MAX_CELL = 200  # the contract's ImportText
# A small file can unpack to gigabytes, and openpyxl makes an object of each tag and attribute. The
# fullest template is about 1.5 MiB and 260,000 of them as Excel saves it.
MAX_UNZIPPED = 10 * 1024 * 1024
MAX_PIECES = 500_000
STYLES, STYLE_WEIGHT = "xl/styles.xml", 4  # a style takes openpyxl about four times a cell
REFUSED = 3  # how the reader's process ends with a message for the person
READ_SECONDS = 10  # the fullest template takes about one
WAIT_SECONDS = 2  # a request that waits holds a thread and a connection the POS may need
BUSY_ES = "Se está leyendo otro archivo. Espera unos segundos y súbelo otra vez."
_one_at_a_time = threading.Lock()  # the memory of one read is bounded, not that of forty

UNITS_ES = "Unidades: kg (kilo), g (gramo), l (litro), ml (mililitro) o pza (pieza)."
EXAMPLES_ES = "Las filas que empiezan con «Ejemplo:» no se importan: bórralas o escribe encima."
INGREDIENTS_ES = (
    "Escribe un insumo por fila. El costo es por la unidad que elijas, sin IVA: si se mide en kg, "
    "lo que cuesta un kilo.",
    "Mínimo: con cuánto quieres que te avisemos; puede ir vacío. Rendimiento: cuánto aprovechas "
    "después de limpiar, en porcentaje, como 90; vacío es 100.",
    f"{UNITS_ES} {EXAMPLES_ES}",
)
RECIPES_ES = (
    "Escribe una fila por cada insumo de cada platillo, repitiendo el nombre del platillo. La "
    "cantidad es para una porción.",
    "El platillo debe estar en tu menú, y el insumo en la hoja Insumos o ya dado de alta en Tamal.",
    f"{UNITS_ES} {EXAMPLES_ES}",
)
INGREDIENT_EXAMPLES = (
    (f"{EXAMPLE} Jitomate", "kg", 22.5, 5, 90),
    (f"{EXAMPLE} Aceite", "l", 38, 2, None),
    (f"{EXAMPLE} Bolillo", "pza", 3, 20, None),
)
RECIPE_EXAMPLES = (
    (f"{EXAMPLE} Torta", "Jitomate", 60, "g"),
    (f"{EXAMPLE} Torta", "Aceite", 10, "ml"),
    (f"{EXAMPLE} Torta", "Bolillo", 1, "pza"),
)

WRONG_FILE_ES = "Ese archivo no es la plantilla. Elige el Excel que descargaste."
TOO_MUCH_ES = "El archivo es demasiado grande. Copia tus filas a una plantilla nueva."
NO_ROWS_ES = "El archivo no trae insumos. Llena la plantilla y súbela otra vez."


# The template ------------------------------------------------------------------------------------


def _dropdown(ws: Worksheet, column: str, first: int, last: int, source: str, warn: str) -> None:
    """A list to pick from. It only warns: the reader understands other spellings."""
    list_ = DataValidation(
        type="list",
        formula1=source,
        errorStyle="warning",
        showErrorMessage=bool(warn),
        errorTitle="Tamal",
        error=warn or None,
    )
    list_.add(f"{column}{first}:{column}{last}")
    ws.add_data_validation(list_)


def _sheet(
    ws: Worksheet,
    notes: Sequence[str],
    columns: Sequence[str],
    widths: Sequence[int],
    examples: Sequence[Sequence[Any]],
) -> int:
    """Title, notes, header and examples; answers the first row to fill."""
    ws.append([f"Tamal · {ws.title}"])
    ws["A1"].font = Font(bold=True, size=16, color="047857")
    for note in notes:
        ws.append([note])
        ws.merge_cells(start_row=ws.max_row, end_row=ws.max_row, start_column=1, end_column=5)
        ws.cell(ws.max_row, 1).alignment = Alignment(wrap_text=True, vertical="top")
        ws.row_dimensions[ws.max_row].height = 32
    ws.append(list(columns))
    header = ws.max_row
    for cell in ws[header][: len(columns)]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", start_color="047857")
    ws.freeze_panes = f"A{header + 1}"
    for i, width in enumerate(widths):
        ws.column_dimensions["ABCDE"[i]].width = width
    for example in examples:
        ws.append(list(example))
        for cell in ws[ws.max_row]:
            cell.font = Font(italic=True, color="55665D")
    return header + 1


def template(dishes: Sequence[str]) -> bytes:
    """The .xlsx to fill; `dishes` are the menu's names."""
    # a control character cannot be written; the reader cleans what it reads the same way
    dishes = [d for d in dict.fromkeys(clean(d, MAX_CELL) for d in dishes) if d]
    wb = Workbook()
    ingredients = wb.active
    assert isinstance(ingredients, Worksheet)
    ingredients.title = INGREDIENTS
    unit_es = f"Usa una de estas unidades: {UNITS.replace(',', ', ')}."
    first = _sheet(
        ingredients, INGREDIENTS_ES, [*INGREDIENT_COLUMNS], (34, 14, 16, 12, 16),
        INGREDIENT_EXAMPLES,
    )  # fmt: skip
    last = first + MAX_INGREDIENTS - 1
    _dropdown(ingredients, "B", first, last, f'"{UNITS}"', unit_es)
    recipes = wb.create_sheet(RECIPES)
    top = _sheet(recipes, RECIPES_ES, [*RECIPE_COLUMNS], (34, 34, 12, 12, 16), RECIPE_EXAMPLES)
    bottom = top + MAX_RECIPE_ROWS - 1
    if dishes:
        lists = wb.create_sheet(LISTS)
        for dish in dishes:
            _append(lists, [dish])  # a name like "=1+1" stays text
        lists.sheet_state = "hidden"
        _dropdown(recipes, "A", top, bottom, f"{LISTS}!$A$1:$A${len(dishes)}",
                  "Ese platillo no está en tu menú.")  # fmt: skip
    _dropdown(recipes, "B", top, bottom, f"{INGREDIENTS}!$A${first}:$A${last}", "")
    _dropdown(recipes, "D", top, bottom, f'"{UNITS}"', unit_es)
    wb.properties.creator = "Tamal"
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


# The reader --------------------------------------------------------------------------------------


def _text(cell: Any, field: str) -> str:
    """A cell as the person sees it: 0.1 and not 0.1000000001, and a yield typed "80%" is 80."""
    value = cell.value
    if isinstance(value, int | float) and not isinstance(value, bool):
        try:
            n = number(value, "")
        except MalformedReport:
            return clean(str(value), MAX_CELL)
        if field == "yield_pct" and "%" in (cell.number_format or ""):
            n *= 100
        return f"{n.normalize():f}"
    return "" if value is None else clean(str(value), MAX_CELL)


def _rows(ws: Any, columns: dict[str, str], limit: int) -> Iterator[dict[str, Any]]:
    """The filled rows of a sheet but its examples: its row number and the text of each field."""
    if ws is None:  # they deleted the sheet they did not need
        return
    wanted = {norm(title): title for title in columns}
    at: dict[str, int] = {}
    count = 0
    for n, row in enumerate(ws.iter_rows(max_row=EXCEL_ROWS, max_col=MAX_COLS), start=1):
        if not at:
            titles = [norm(cell.value) for cell in row]
            if set(wanted) <= set(titles):
                at = {columns[title]: titles.index(key) for key, title in wanted.items()}
            elif n == HEADER_WITHIN:
                break
            continue
        # a row can be shorter than the header
        got = {f: _text(row[i], f) if i < len(row) else "" for f, i in at.items()}
        if not any(got.values()) or norm(next(iter(got.values()))).startswith(norm(EXAMPLE)):
            continue
        count += 1
        if count > limit:
            raise MalformedReport(
                f"La hoja «{ws.title}» trae más de {limit:,} filas. Divídela en dos archivos."
            )
        yield {"row": n, **got}
    if not at:
        raise MalformedReport(WRONG_FILE_ES, f"no header in {ws.title}")


def _bounded(data: bytes) -> None:
    """Refuses, before openpyxl loads anything, a file that would take too much memory."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        size = sum(i.file_size for i in z.infolist())  # a member never yields more than it declares
        if size > MAX_UNZIPPED:
            raise MalformedReport(TOO_MUCH_ES, f"{size} bytes unzipped")
        pieces = 0
        for i in z.infolist():
            body = z.read(i)
            weight = STYLE_WEIGHT if i.filename == STYLES else 1
            pieces += weight * (body.count(b"<") + body.count(b"="))
    if pieces > MAX_PIECES:
        raise MalformedReport(TOO_MUCH_ES, f"{pieces} tags and attributes")


def read(data: bytes) -> inv.ImportDraft:
    """The rows of a filled template. `ReportError`, with what to tell the person, for a file that
    is not one or has no rows.

    In a process of its own with a deadline: a few bytes can keep openpyxl busy for minutes (a long
    number format, thousands of sheets), and in this one that would stop every other request."""
    if not _one_at_a_time.acquire(timeout=WAIT_SECONDS):
        raise MalformedReport(BUSY_ES, "another file is being read")
    try:
        done = subprocess.run(
            [sys.executable, "-m", __name__], input=data, capture_output=True, timeout=READ_SECONDS
        )
    except subprocess.TimeoutExpired:
        raise MalformedReport(TOO_MUCH_ES, f"over {READ_SECONDS} seconds") from None
    finally:
        _one_at_a_time.release()
    if done.returncode == REFUSED:
        raise MalformedReport(*json.loads(done.stdout))
    if done.returncode < 0:  # the system killed it, for its memory
        raise MalformedReport(TOO_MUCH_ES, f"killed by signal {-done.returncode}")
    if done.returncode != 0:
        raise RuntimeError(f"the reader ended with {done.returncode}: {done.stderr[-500:]!r}")
    return inv.ImportDraft.model_validate_json(done.stdout)


def _read(data: bytes) -> inv.ImportDraft:
    try:
        _bounded(data)
        wb = open_workbook(data)
        sheets = {norm(name): name for name in wb.sheetnames}
        found = {n: wb[sheets[norm(n)]] for n in (INGREDIENTS, RECIPES) if norm(n) in sheets}
        if not found:
            raise MalformedReport(WRONG_FILE_ES, "no sheet Insumos or Recetas")
        one = _rows(found.get(INGREDIENTS), INGREDIENT_COLUMNS, MAX_INGREDIENTS)
        two = _rows(found.get(RECIPES), RECIPE_COLUMNS, MAX_RECIPE_ROWS)
        draft = inv.ImportDraft(
            ingredients=[inv.IngredientImportRow(**r) for r in one],
            recipes=[inv.RecipeImportRow(**r) for r in two],
        )
    except MalformedReport:
        raise
    except Exception as e:  # zip, XML or openpyxl errors, also while the rows are read
        raise UnreadableFile(WRONG_FILE_ES, f"{type(e).__name__}: {e}") from e
    if not draft.ingredients and not draft.recipes:
        raise ReportError(NO_ROWS_ES)
    return draft


if __name__ == "__main__":  # the process `read` starts
    try:
        sys.stdout.buffer.write(_read(sys.stdin.buffer.read()).model_dump_json().encode())
    except ReportError as refused:
        sys.stdout.write(json.dumps([refused.message_es, refused.detail]))
        sys.exit(REFUSED)
