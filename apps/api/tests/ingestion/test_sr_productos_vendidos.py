"""MR-15: the "Productos vendidos" parser and the registry that picks it.

The golden file test for every SR sample is in test_golden.py. Wrong files must raise a
ReportError with a Spanish message, never crash.
"""

import io
import zipfile
from decimal import Decimal
from typing import Any

import pytest
from openpyxl import Workbook

from mermia_api.ingestion.errors import (
    MalformedReport,
    ReportError,
    UnknownReport,
    UnreadableFile,
)
from mermia_api.ingestion.registry import _parse_xlsx, parse_file
from mermia_api.ingestion.xlsx import number

HEADER = ["Clave", "Descripción", "Grupo", "Cantidad", "Precio", "Importe", "Descuento", "Total"]


def xlsx(*rows: list[Any], title: str = "Productos vendidos") -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = title
    for row in rows:
        ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def report(*lines: list[Any], total: list[Any] | None = None, header: list[str] = HEADER) -> bytes:
    return xlsx(
        ["Taquería El Güero - Centro"],
        ["Productos vendidos en general"],
        ["Del 11/10/2026 al 11/10/2026"],
        [],
        header,
        *lines,
        total if total is not None else [None, "Total", None, 3, None, 195, 5, 190],
    )


PASTOR = ["P001", "Tacos al pastor (orden de 3)", "Tacos", 2, 65, 130, 5, 125]
COCA = ["P043", "Coca-Cola", "Bebidas", 1, 30, 30, 0, 30]
AGUA = ["P040", "Agua de horchata", "Bebidas", 1, 35, 35, 0, 35]


def test_a_small_report() -> None:
    batch = parse_file(report(PASTOR, COCA, AGUA))
    assert batch.parser == "sr.productos_vendidos@v1"
    assert batch.location_hint == "Centro"
    assert (str(batch.period.from_), str(batch.period.to)) == ("2026-10-11", "2026-10-11")
    assert (batch.totals.net_sales, batch.totals.units, batch.totals.lines) == (
        19000,
        Decimal(3),
        3,
    )
    pastor = batch.item_sales[0]
    assert (pastor.units, pastor.gross, pastor.discount, pastor.net) == (
        Decimal(2),
        13000,
        500,
        12500,
    )
    assert [m.category for m in batch.menu_items] == ["Tacos", "Bebidas", "Bebidas"]
    assert batch.issues == []


@pytest.mark.parametrize("label", ["Total:", "Totales", "Total general"])
def test_the_total_row_reads_like_ventas_por_dia(label: str) -> None:
    batch = parse_file(report(PASTOR, COCA, AGUA, total=[None, label, None, 3, None, 195, 5, 190]))
    assert batch.totals.net_sales == 19000
    assert [m.name for m in batch.menu_items] == [
        "Tacos al pastor (orden de 3)",
        "Coca-Cola",
        "Agua de horchata",
    ]


def test_headers_match_without_accents_or_case() -> None:
    header = [
        "CLAVE",
        "Descripcion",
        "grupo",
        "Cantidad",
        "PRECIO",
        "Importe",
        "Descuento",
        "Total ",
    ]
    assert parse_file(report(PASTOR, COCA, AGUA, header=header)).totals.lines == 3


def test_decimal_pesos_and_quantities_are_exact() -> None:
    line = ["P099", "Carne por kilo", "Extras", 1.5, 189.9, 284.85, 0, 284.85]
    batch = parse_file(report(line, total=[None, "Total", None, 1.5, None, 284.85, 0, 284.85]))
    assert (batch.item_sales[0].units, batch.item_sales[0].net) == (Decimal("1.5"), 28485)


def test_importe_that_is_not_qty_times_price_is_a_warning() -> None:
    line = ["P043", "Coca-Cola", "Bebidas", 2, 30, 50, 0, 50]
    batch = parse_file(report(line, total=[None, "Total", None, 2, None, 50, 0, 50]))
    assert [(i.severity, i.code, i.row_ref) for i in batch.issues] == [
        ("warning", "sr.importe_mismatch", "6")
    ]


def test_location_hint_is_optional() -> None:
    data = xlsx(
        ["Productos vendidos"],
        ["Del 11/10/2026 al 11/10/2026"],
        HEADER,
        COCA,
        [None, "Total", None, 1, None, 30, 0, 30],
    )
    assert parse_file(data).location_hint is None


# --- wrong files: a clear Spanish message, never a crash ----------------------------------


def test_not_an_excel_file() -> None:
    with pytest.raises(UnreadableFile) as e:
        parse_file(b"%PDF-1.7 not a spreadsheet")
    assert "Excel" in e.value.message_es


def test_old_xls_is_named() -> None:
    with pytest.raises(UnreadableFile) as e:
        parse_file(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 64)
    assert ".xls" in e.value.message_es


def test_another_sr_report_is_not_recognized() -> None:
    other = xlsx(
        ["Taquería El Güero - Centro"],
        ["Ventas por mesero"],
        ["Del 11/10/2026 al 11/10/2026"],
        ["Mesero", "Cuentas", "Venta"],
        ["Lupita", 12, 2400],
    )
    with pytest.raises(UnknownReport) as e:
        parse_file(other)
    assert "«Productos vendidos», «Ventas por día», «Recetas»" in e.value.message_es


def test_a_spreadsheet_without_the_header_is_not_recognized() -> None:
    with pytest.raises(UnknownReport):
        parse_file(xlsx(["Inventario"], ["Clave", "Nombre", "Existencia"], ["A1", "Tortilla", 10]))


@pytest.mark.parametrize(
    ("data", "fragment"),
    [
        (report(PASTOR, total=[]), "Total"),
        (report(["P001", "Pastor", "Tacos", 2, 65, 130, 5, 130]), "Importe"),
        (report(["P001", None, "Tacos", 2, 65, 130, 5, 125]), "descripción"),
        (report(["P001", "Pastor", "Tacos", 2, 65, 130.001, 0, 130.001]), "dos decimales"),
        (report(["P001", "Pastor", "Tacos", "dos", 65, 130, 0, 130]), "no es un número"),
        (
            xlsx(["Productos vendidos"], HEADER, COCA, [None, "Total", None, 1, None, 30, 0, 30]),
            "periodo",
        ),
        (xlsx(["Productos vendidos"], ["Del 31/02/2026 al 31/02/2026"], HEADER), "fecha"),
    ],
    ids=[
        "no-total-row",
        "total-not-importe-minus-descuento",
        "no-description",
        "three-decimals",
        "text-quantity",
        "no-period",
        "bad-date",
    ],
)
def test_malformed_reports_say_why(data: bytes, fragment: str) -> None:
    with pytest.raises(MalformedReport) as e:
        parse_file(data)
    assert fragment in e.value.message_es


def test_every_error_is_a_report_error() -> None:
    for cls in (UnreadableFile, UnknownReport, MalformedReport):
        assert issubclass(cls, ReportError)


# --- damaged or hostile files (skeptic review): still a ReportError -----------------------


def corrupt(part: str, content: bytes) -> bytes:
    src = io.BytesIO(report(PASTOR, COCA, AGUA))
    out = io.BytesIO()
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(out, "w") as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == part:
                data = content(data) if callable(content) else content
            zout.writestr(item, data)
    return out.getvalue()


@pytest.mark.parametrize(
    ("part", "content"),
    [
        ("xl/workbook.xml", b"<not xml"),
        ("xl/styles.xml", b"<not xml"),
        ("xl/worksheets/sheet1.xml", lambda d: d[: len(d) // 2]),
        ("xl/worksheets/sheet1.xml", lambda d: d.replace(b"<v>130</v>", b"<v>abc</v>", 1)),
    ],
    ids=["workbook-xml", "styles-xml", "truncated-sheet", "bad-numeric-cell"],
)
def test_a_damaged_xlsx_is_unreadable_not_a_crash(part: str, content: Any) -> None:
    with pytest.raises(ReportError):
        parse_file(corrupt(part, content))


@pytest.mark.parametrize(
    "line",
    [
        ["P001", "Pastor", "Tacos", 2, 65, "Infinity", 0, "Infinity"],
        ["P001", "Pastor", "Tacos", 2, 65, "sNaN", 0, "sNaN"],
        ["P001", "Pastor", "Tacos", 1e25, 65, 130, 0, 130],
        ["P001", "Pastor", "Tacos", 1e15, 65, 130, 0, 130],
        ["P001", "Pastor", "Tacos", 2, 65, 1e18, 0, 1e18],
    ],
    ids=["infinity", "snan", "qty-1e25", "qty-1e15", "importe-1e18"],
)
def test_non_finite_or_huge_numbers_are_malformed(line: list[Any]) -> None:
    with pytest.raises(MalformedReport):
        parse_file(report(line))


def test_a_reversed_period_is_malformed() -> None:
    data = xlsx(
        ["Productos vendidos"],
        ["Del 12/10/2026 al 11/10/2026"],
        HEADER,
        COCA,
        [None, "Total", None, 1, None, 30, 0, 30],
    )
    with pytest.raises(MalformedReport) as e:
        parse_file(data)
    assert "periodo" in e.value.message_es


def test_items_after_total_are_not_dropped_silently() -> None:
    data = xlsx(
        ["X - Centro"],
        ["Productos vendidos"],
        ["Del 11/10/2026 al 11/10/2026"],
        HEADER,
        PASTOR,
        [None, "Total", None, 2, None, 130, 5, 125],
        COCA,
        [None, "Total", None, 1, None, 30, 0, 30],
    )
    with pytest.raises(MalformedReport) as e:
        parse_file(data)
    assert "después de la fila" in e.value.message_es


def test_a_text_footer_after_total_is_fine() -> None:
    data = xlsx(
        ["X - Centro"],
        ["Productos vendidos"],
        ["Del 11/10/2026 al 11/10/2026"],
        HEADER,
        COCA,
        [None, "Total", None, 1, None, 30, 0, 30],
        ["Impreso el 12/10/2026 09:00"],
    )
    assert parse_file(data).totals.lines == 1


def test_excel_float_artifacts_are_read_as_excel_shows_them() -> None:
    line = [
        "P099",
        "Carne por kilo",
        "Extras",
        1.5,
        189.9,
        284.84999999999997,
        0,
        284.84999999999997,
    ]
    total = [None, "Total", None, 1.5, None, 284.84999999999997, 0, 284.84999999999997]
    assert parse_file(report(line, total=total)).item_sales[0].net == 28485


def test_an_odd_price_is_only_a_warning() -> None:
    line = ["P043", "Coca-Cola", "Bebidas", 1, 30.125, 30, 0, 30]
    batch = parse_file(report(line, total=[None, "Total", None, 1, None, 30, 0, 30]))
    assert [i.code for i in batch.issues] == ["sr.importe_mismatch"]


def test_an_oversized_file_is_refused_before_reading() -> None:
    with pytest.raises(MalformedReport) as e:
        parse_file(b"PK" + b"\0" * (10 * 1024 * 1024))
    assert "grande" in e.value.message_es


# --- review on #58 ---------------------------------------------------------------------------


def test_an_unexpected_parser_error_is_logged_and_reported_as_unreadable(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from mermia_api.ingestion import registry

    def boom(wb: Any) -> Any:
        raise RuntimeError("parser bug")

    stub = registry.XlsxParser("test.stub@v1", "Stub", lambda wb: True, boom)
    monkeypatch.setattr(registry, "XLSX_PARSERS", (stub,))
    with (
        caplog.at_level("ERROR", logger="mermia_api.ingestion.registry"),
        pytest.raises(UnreadableFile),
    ):
        _parse_xlsx(report(PASTOR))
    assert [r.exc_info[0] for r in caplog.records if r.exc_info] == [RuntimeError]


def test_a_repeated_clave_is_refused_naming_the_rows() -> None:
    again = ["P001", "Tacos al pastor (orden de 3)", "Tacos", 1, 65, 65, 0, 65]
    with pytest.raises(MalformedReport) as e:
        parse_file(report(PASTOR, again, total=[None, "Total", None, 3, None, 195, 5, 190]))
    assert "Las filas 6 y 7" in e.value.message_es and "P001" in e.value.message_es


def test_two_rows_without_clave_and_the_same_name_are_refused() -> None:
    a = [None, "Refresco", "Bebidas", 1, 30, 30, 0, 30]
    with pytest.raises(MalformedReport) as e:
        parse_file(report(a, a, total=[None, "Total", None, 2, None, 60, 0, 60]))
    assert "Refresco" in e.value.message_es


def test_an_item_called_total_is_an_item() -> None:
    combo = ["P050", "Total", "Especialidades", 1, 120, 120, 0, 120]
    batch = parse_file(report(combo, total=[None, "Total", None, 1, None, 120, 0, 120]))
    assert [x.item_name for x in batch.item_sales] == ["Total"]
    assert batch.totals.lines == 1


def test_a_sheet_with_too_many_rows_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    from mermia_api.ingestion.parsers import sr_productos_vendidos

    monkeypatch.setattr(sr_productos_vendidos, "MAX_ROWS", 2)
    with pytest.raises(MalformedReport) as e:
        _parse_xlsx(report(PASTOR, COCA, AGUA))
    assert "renglones" in e.value.message_es


def test_the_en_general_title_is_recognized() -> None:
    assert parse_file(report(PASTOR)).parser.startswith("sr.productos_vendidos")


@pytest.mark.parametrize(
    "name",
    ["Reporte de productos vendidos", "Productos vendidos del 11/10/2026 al 11/10/2026"],
)
def test_a_longer_report_name_is_not_recognized(name: str) -> None:
    data = xlsx(
        ["Taquería El Güero - Centro"],
        [name],
        ["Del 11/10/2026 al 11/10/2026"],
        [],
        HEADER,
        PASTOR,
        [None, "Total", None, 2, None, 130, 5, 125],
    )
    with pytest.raises(UnknownReport):
        parse_file(data)


# --- review on #72: commas in text numbers --------------------------------------------------


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("1,250", Decimal(1250)),
        ("12,345.5", Decimal("12345.5")),
        ("1,234,567.89", Decimal("1234567.89")),
        ("-1,250", Decimal(-1250)),
        (" 1,250.00 ", Decimal("1250.00")),
        ("0.075", Decimal("0.075")),
    ],
)
def test_a_text_number_with_thousands_commas_is_read(value: str, expected: Decimal) -> None:
    assert number(value, "la fila 6 (Cantidad)") == expected


@pytest.mark.parametrize(
    "value", ["0,075", "1,5", "12,34", "1,2345", "01,250", "1,25,000", ",250", "1,250,", "1,,250"]
)
def test_a_comma_that_is_not_a_thousands_separator_is_refused(value: str) -> None:
    with pytest.raises(MalformedReport) as e:
        number(value, "la fila 6 (Cantidad)")
    assert f"«{value}»" in e.value.message_es
    assert "coma" in e.value.message_es


def test_a_decimal_comma_quantity_refuses_the_report() -> None:
    line = ["P099", "Carne por kilo", "Extras", "1,5", 189.9, 284.85, 0, 284.85]
    with pytest.raises(MalformedReport) as e:
        parse_file(report(line, total=[None, "Total", None, 1.5, None, 284.85, 0, 284.85]))
    assert "coma" in e.value.message_es


@pytest.mark.parametrize("value", ["$1,974.05", "(1,250)", "$ 1,250", "(1,250.00)"])
def test_a_currency_sign_or_parentheses_is_named_not_blamed_on_the_comma(value: str) -> None:
    with pytest.raises(MalformedReport) as e:
        number(value, "la fila 6 (Importe)")
    assert f"«{value}»" in e.value.message_es
    assert "coma" not in e.value.message_es
    assert "signo de pesos o paréntesis" in e.value.message_es
