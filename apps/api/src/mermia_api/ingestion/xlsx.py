"""Reading SR Excel exports: open a workbook from bytes and normalize cell values."""

from __future__ import annotations

import io
import re
import unicodedata
import zipfile
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import load_workbook
from openpyxl.workbook.workbook import Workbook

from mermia_api.ingestion.errors import MalformedReport, UnreadableFile
from mermia_api.ingestion.safe_text import MAX_TEXT, clean, shown

Row = tuple[Any, ...]

MAX_BYTES = 10 * 1024 * 1024  # an SR report for one location and period is far smaller
# A small file can unpack to gigabytes, and openpyxl makes an object of each tag and attribute. The
# fullest storeroom template is about 1.5 MiB and 260,000 of them as Excel saves it.
MAX_UNZIPPED = 10 * 1024 * 1024
MAX_PIECES = 500_000
STYLES, STYLE_WEIGHT = "xl/styles.xml", 4  # a style takes openpyxl about four times a cell
# read_only mode pads every row to the width the sheet declares in <dimension>, which a file
# can set to 16,384 columns. No report has more than a few dozen.
MAX_COLS = 64
MAX_NUMBER = Decimal(10) ** 12  # fits Quantity (12 integer digits) and Cents (bigint) alike
# A comma in a text number is read only as a thousands separator in a full grouping (1,250.5).
# Anything else ("0,075", "1,5") may be a decimal comma: refused, never guessed (x1000 off).
THOUSANDS = re.compile(r"[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?")


TOO_MUCH_ES = (
    "El archivo es demasiado grande para un reporte diario. Envíame el reporte de un solo periodo."
)


def _check_size(data: bytes, too_much_es: str) -> None:
    """Refuses, before openpyxl loads anything, a file that would take too much memory."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        size = sum(i.file_size for i in z.infolist())  # a member never yields more than it declares
        if size > MAX_UNZIPPED:
            raise MalformedReport(too_much_es, f"{size} bytes unzipped")
        pieces = 0
        for i in z.infolist():
            body = z.read(i)
            weight = STYLE_WEIGHT if i.filename == STYLES else 1
            pieces += weight * (body.count(b"<") + body.count(b"="))
    if pieces > MAX_PIECES:
        raise MalformedReport(too_much_es, f"{pieces} tags and attributes")


def open_workbook(data: bytes, too_much_es: str = TOO_MUCH_ES) -> Workbook:
    """The workbook in `data`, values only. Old .xls files (SR 8 can export them) are not read
    yet. It can still take minutes: only a process of its own calls it (`bounded`)."""
    if len(data) > MAX_BYTES:
        raise MalformedReport(too_much_es, f"{len(data)} bytes > {MAX_BYTES}")
    if data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        # OLE2: an old .xls, or an .xlsx protected with a password
        raise UnreadableFile(
            "Recibí un Excel antiguo (.xls) o protegido con contraseña. Por ahora necesito el "
            "reporte como .xlsx sin contraseña: en Soft Restaurant, expórtalo a Excel 2007 o "
            "posterior.",
            "OLE2 container (.xls or encrypted .xlsx)",
        )
    try:
        _check_size(data, too_much_es)
        return load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except MalformedReport:
        raise
    except Exception as e:  # zip, XML or openpyxl errors: a file we cannot read
        raise UnreadableFile(
            "No pude abrir el archivo. Envíamelo en Excel (.xlsx): el reporte de Soft Restaurant "
            "o la plantilla de recetas.",
            f"{type(e).__name__}: {e}",
        ) from e


def rows(wb: Workbook, sheet: str, max_row: int | None = None) -> list[Row]:
    return [
        tuple(r) for r in wb[sheet].iter_rows(max_row=max_row, max_col=MAX_COLS, values_only=True)
    ]


def norm(value: Any) -> str:
    """Text for matching headers: no accents, lower case, single spaces."""
    if value is None:
        return ""
    text = unicodedata.normalize("NFKD", str(value))
    text = "".join(c for c in text if not unicodedata.combining(c))
    return " ".join(text.lower().split())


def text(value: Any) -> str | None:
    """A text cell, cleaned (no control or bidi characters) and capped; None when blank."""
    if value is None:
        return None
    return clean(str(value), MAX_TEXT) or None


def _without_thousands(s: str, where: str) -> str:
    if "," not in s:
        return s
    if THOUSANDS.fullmatch(s):
        return s.replace(",", "")
    if any(c in s for c in "$()"):
        raise MalformedReport(
            f"El valor «{shown(s)}» en {where} tiene signo de pesos o paréntesis. Envíame el "
            "archivo con números sin formato (por ejemplo 1250.50 o -1250).",
            f"currency sign or parentheses in a number at {where}: {shown(s)!r}",
        )
    raise MalformedReport(
        f"El valor «{shown(s)}» en {where} tiene una coma que no es separador de miles; no sé si "
        "es decimal. Envíame el archivo con punto decimal (por ejemplo 0.075).",
        f"ambiguous comma in a number at {where}: {shown(s)!r}",
    )


def number(value: Any, where: str) -> Decimal:
    """An exact decimal from a numeric cell. Floats go through their shortest repr (0.1 -> 0.1)."""
    if isinstance(value, bool) or value is None:
        raise MalformedReport(
            f"Falta un número en {where}.", f"expected a number at {where}, got {value!r}"
        )
    try:
        if isinstance(value, int | Decimal):
            d = Decimal(value)
        elif isinstance(value, float):
            # 15 significant digits, Excel's precision: 284.84999999999997 is 284.85
            d = Decimal(f"{value:.15g}")
        else:
            d = Decimal(_without_thousands(str(value).strip(), where))
    except InvalidOperation as e:
        raise MalformedReport(
            f"El valor «{shown(str(value))}» en {where} no es un número.",
            f"not a number at {where}: {shown(str(value))!r}",
        ) from e
    if not d.is_finite() or abs(d) >= MAX_NUMBER:
        raise MalformedReport(
            f"El valor «{shown(str(value))}» en {where} no es un número válido.",
            f"non-finite or out-of-range number at {where}: {shown(str(value))!r}",
        )
    return d


def centavos(value: Any, where: str) -> int:
    """Pesos in a cell as integer centavos. More than 2 decimals is an error, never rounded away."""
    cents = number(value, where) * 100
    if cents != cents.to_integral_value():
        raise MalformedReport(
            f"El importe {shown(str(value))} en {where} tiene más de dos decimales.",
            f"amount with more than 2 decimals at {where}: {shown(str(value))!r}",
        )
    return int(cents)
