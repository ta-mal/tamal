"""TM-186: the storeroom's spreadsheet: what the template holds and how its cells are read."""

import io
import zipfile
from typing import Any

import pytest
from openpyxl import Workbook, load_workbook

from mermia_api.ingestion import bounded
from mermia_api.ingestion import inventory_sheet as sheet
from mermia_api.ingestion.errors import ReportError
from mermia_api.ingestion.registry import parse_file

INGREDIENTS, RECIPES = list(sheet.INGREDIENT_COLUMNS), list(sheet.RECIPE_COLUMNS)


def book(*ingredients: Any, recipes: Any = ()) -> bytes:
    """A file with only the headers and these rows: `row` 2 is the first."""
    wb = Workbook()
    one = wb.active
    assert one is not None
    one.title = "Insumos"
    two = wb.create_sheet("Recetas")
    for ws, rows in ((one, [INGREDIENTS, *ingredients]), (two, [RECIPES, *recipes])):
        for row in rows:
            ws.append(list(row))
    return saved(wb)


def saved(wb: Workbook) -> bytes:
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def fill(data: bytes, name: str, *rows: Any) -> bytes:
    """The template with `rows` written over its examples."""
    wb = load_workbook(io.BytesIO(data))
    ws = wb[name]
    header = next(c.row for c in ws["A"] if c.value in ("Insumo", "Platillo"))
    for n, row in enumerate(rows, start=header + 1):
        for column, value in enumerate(row, start=1):
            ws.cell(n, column, value)
    return saved(wb)


def test_the_template_has_the_sheets_the_units_and_the_menu() -> None:
    wb = load_workbook(io.BytesIO(sheet.template(["Taco", "=1+1", "@cmd"])))
    assert wb.sheetnames == ["Insumos", "Recetas", "Listas"]
    assert wb["Listas"].sheet_state == "hidden"
    lists = wb["Listas"]["A"]
    assert [(c.value, c.data_type) for c in lists] == [("Taco", "s"), ("=1+1", "s"), ("@cmd", "s")]
    assert all(c.quotePrefix for c in lists[1:])
    sources = {
        ws: {str(d.sqref)[0]: d.formula1 for d in wb[ws].data_validations.dataValidation}
        for ws in ("Insumos", "Recetas")
    }
    assert sources["Insumos"] == {"B": '"kg,g,l,ml,pza"'}
    assert sources["Recetas"]["A"] == "Listas!$A$1:$A$3"
    assert sources["Recetas"]["D"] == '"kg,g,l,ml,pza"'
    assert load_workbook(io.BytesIO(sheet.template([]))).sheetnames == ["Insumos", "Recetas"]


def test_a_full_template_is_read() -> None:
    """The most rows the contract takes, each with its own text, are far from the size limits."""
    ingredients = [(f"Insumo número {n}", "kg", 10.5, 3, 90) for n in range(1000)]
    recipes = [(f"Platillo número {n}", f"Insumo número {n % 1000}", 60, "g") for n in range(5000)]
    draft = sheet.read(book(*ingredients, recipes=recipes))
    assert (len(draft.ingredients), len(draft.recipes)) == (1000, 5000)


def test_a_dish_name_with_control_characters_does_not_break_the_template() -> None:
    wb = load_workbook(io.BytesIO(sheet.template(["Taco\x0bx", "Taco x", "\x00"])))
    assert [c.value for c in wb["Listas"]["A"]] == ["Taco x"]


def test_a_file_that_never_ends_is_stopped(monkeypatch: pytest.MonkeyPatch) -> None:
    """openpyxl takes minutes to see that this number format is not a date."""
    slow = b'<numFmts><numFmt numFmtId="0" formatCode="' + b"[" * 2_000_000 + b'"/></numFmts>'
    data = _with("xl/styles.xml", b"<fonts", slow)
    monkeypatch.setattr(bounded, "READ_SECONDS", 2)
    for read in (sheet.read, parse_file):
        with pytest.raises(ReportError, match="over 2 seconds"):
            read(data)


def test_a_second_file_does_not_queue_behind_a_slow_one(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(bounded, "WAIT_SECONDS", 0.01)
    with bounded._one_at_a_time, pytest.raises(ReportError, match="another file"):
        sheet.read(b"")


def test_an_untouched_example_is_never_imported() -> None:
    with pytest.raises(ReportError, match="no trae insumos"):
        sheet.read(sheet.template(["Taco"]))
    # one example written over, the other two left as they came
    data = fill(sheet.template(["Taco"]), "Insumos", ("Jitomate", "kg", 25, None, None))
    (row,) = sheet.read(data).ingredients
    assert (row.name, row.unit, row.cost, row.row) == ("Jitomate", "kg", "25", 6)


def test_a_cell_reads_as_the_person_sees_it() -> None:
    wb = load_workbook(io.BytesIO(book(
        (" Jitomate\n bola ", "KG", 284.84999999999997, "1,500", 0.8),
        (None, None, None, None, None),
        ("Sal", "g", 0.00001, 5, 90),
    )))  # fmt: skip
    wb["Insumos"]["E2"].number_format = "0%"
    first, second = sheet.read(saved(wb)).ingredients
    assert first.model_dump(exclude={"use_file_cost"}) == {
        "row": 2, "name": "Jitomate bola", "unit": "KG", "cost": "284.85", "min_qty": "1,500",
        "yield_pct": "80"}  # fmt: skip
    assert (second.row, second.cost, second.yield_pct) == (4, "0.00001", "90")


def test_columns_are_found_by_their_title() -> None:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "RECETAS"
    ws.append(["mis notas"])
    ws.append(["UNIDAD", "cantidad", "Insumo", "Notas", "platillo"])
    ws.append(["g", 60, "Jitomate", "x", "Torta"])
    (row,) = sheet.read(saved(wb)).recipes
    assert (row.row, row.dish, row.ingredient, row.qty, row.unit) == (
        3, "Torta", "Jitomate", "60", "g")  # fmt: skip


def _bomb() -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/sharedStrings.xml", b"0" * (101 * 1024 * 1024))
    return out.getvalue()


def _with(part: str, before: bytes, more: bytes) -> bytes:
    """The template with `more` inside one of its parts."""
    src, out = zipfile.ZipFile(io.BytesIO(sheet.template(["Taco"]))), io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name in src.namelist():
            body = src.read(name)
            z.writestr(name, body.replace(before, more + before) if name == part else body)
    return out.getvalue()


def _other() -> bytes:
    wb = Workbook()
    wb.create_sheet("Insumos").append(["Insumo", "Unidad base"])
    return saved(wb)


@pytest.mark.parametrize(
    ("data", "says"),
    [
        (b"hola", "no es la plantilla"),
        (b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"0" * 600, "no es la plantilla"),
        (_bomb(), "plantilla nueva"),
        # small once unzipped, but each tag is an object: 1 GB if these were loaded
        (_with("xl/worksheets/sheet1.xml", b"</sheetData>", b"<c/>" * 500_000), "plantilla nueva"),
        (_with("xl/styles.xml", b"</cellXfs>", b"<xf/>" * 150_000), "plantilla nueva"),
        (saved(Workbook()), "no es la plantilla"),
        (_other(), "no es la plantilla"),
        (book(), "no trae insumos"),
        (book(*[(f"x{n}", "kg", 1) for n in range(1001)]), "más de 1,000 filas"),
    ],
)
def test_a_file_that_is_not_one_says_why(data: bytes, says: str) -> None:
    with pytest.raises(ReportError) as refused:
        sheet.read(data)
    assert says in refused.value.message_es
    assert "Soft Restaurant" not in refused.value.message_es


@pytest.mark.parametrize(
    "data",
    [
        _bomb(),
        _with("xl/worksheets/sheet1.xml", b"</sheetData>", b"<c/>" * 500_000),
        _with("xl/styles.xml", b"</cellXfs>", b"<xf/>" * 150_000),
    ],
)
def test_the_report_importer_refuses_a_file_that_would_fill_the_memory(data: bytes) -> None:
    """TM-1467: before openpyxl loads it, and with its own words."""
    with pytest.raises(ReportError) as refused:
        parse_file(data)
    assert "reporte diario" in refused.value.message_es
