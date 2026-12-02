"""Pieces every Soft Restaurant report shares: the title block and bounded sheet reading.

PROVISIONAL like the layouts themselves (01 section 3, SR 8 manual; MR-5 decides): a title block
of "<restaurant> - <location>", the report name and "Del dd/mm/yyyy al dd/mm/yyyy", then a header
row and one table.
"""

from __future__ import annotations

import datetime as dt
import re
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from openpyxl.workbook.workbook import Workbook

from mermia_api.ingestion.errors import MalformedReport
from mermia_api.ingestion.xlsx import Row, centavos, norm, rows, text
from mermia_contracts.batch import Period

SEARCH_ROWS = 15  # the header sits in the title block at the top of the sheet
DATE = r"(\d{1,2})/(\d{1,2})/(\d{4})"
Columns = dict[str, tuple[int, str]]  # normalized name -> (index, header as given)
PERIOD = re.compile(r"del\s+(\d{1,2}/\d{1,2}/\d{4})\s+al\s+(\d{1,2}/\d{1,2}/\d{4})")


def sr_date(value: str, where: str = "del encabezado") -> dt.date:
    """A dd/mm/yyyy date as SR prints it."""
    m = re.fullmatch(DATE, value.strip())
    if m is None:
        raise MalformedReport(
            f"La fecha «{value}» {where} no tiene el formato dd/mm/aaaa.", f"bad date {value!r}"
        )
    day, month, year = (int(x) for x in m.groups())
    try:
        return dt.date(year, month, day)
    except ValueError as e:
        raise MalformedReport(
            f"La fecha {value} {where} no es válida.", f"bad date {value!r}"
        ) from e


def period(title: list[Row]) -> Period:
    """The "Del ... al ..." line of the title block."""
    for row in title:
        for cell in row:
            m = PERIOD.search(norm(cell))
            if m:
                start, end = sr_date(m[1]), sr_date(m[2])
                if start > end:
                    raise MalformedReport(
                        f"El periodo del reporte empieza ({m[1]}) después de terminar ({m[2]}).",
                        "period from > to",
                    )
                return Period.model_validate({"from": start, "to": end})
    raise MalformedReport(
        "No encontré el periodo del reporte (la línea «Del ... al ...»).",
        "no period line in the title block",
    )


def location_hint(title: list[Row]) -> str | None:
    """The location after the last " - " of the first title line ("El Güero - Centro")."""
    first = text(title[0][0]) if title and title[0] else None
    if first and " - " in first:
        return first.rsplit(" - ", 1)[1].strip() or None
    return None


def is_number(value: object) -> bool:
    return isinstance(value, int | float | Decimal) and not isinstance(value, bool)


TOTAL_LABELS = frozenset({"total", "totales", "total general"})


def is_total_label(value: Any) -> bool:
    """Whether a cell names the closing row: "Total", "Totales", "Total general", "Total:"."""
    return norm(value).rstrip(" :") in TOTAL_LABELS


def find_table(
    wb: Workbook, header_at: Callable[[list[Row]], int | None], *titles: str
) -> tuple[str, int] | None:
    """The first sheet with one of `titles` above its header in the top rows, and the header's
    index (only those top rows are read)."""
    for name in wb.sheetnames:
        top = rows(wb, name, max_row=SEARCH_ROWS)
        h = header_at(top)
        if h is not None and has_title(top, h, *titles):
            return name, h
    return None


def has_title(top: list[Row], header_at: int, *titles: str) -> bool:
    """Whether a cell above the header is exactly one of the report names (a longer name such as
    "Ventas por día por mesero" is another report)."""
    return any(norm(c) in titles for row in top[:header_at] for c in row)


def read_table(
    wb: Workbook,
    sheet: str,
    header_at: int,
    max_rows: int,
    *,
    what: str = "El reporte",
    fix: str = "envíame un periodo más corto",
) -> list[Row]:
    """The sheet down to at most `max_rows` rows below the header (one more is read to know
    there are too many), so a small zip cannot unpack into a huge sheet. `what` and `fix` word
    the refusal for the file at hand (an SR report by default, or the recipe template)."""
    sheet_rows = rows(wb, sheet, max_row=header_at + 1 + max_rows + 1)
    if len(sheet_rows) > header_at + 1 + max_rows:
        raise MalformedReport(
            f"{what} tiene más de {max_rows:,} renglones; {fix}.",
            f"more than {max_rows} rows below the header",
        )
    return sheet_rows


def columns(
    header: Row, known: Collection[str], aliases: Mapping[str, str] | None = None
) -> Columns:
    """The header's known columns by normalized name; a known column given twice (under any of
    its `aliases`, normalized name -> known name) is refused."""
    cols: Columns = {}
    for i, cell in enumerate(header):
        name = norm(cell)
        name = (aliases or {}).get(name, name)
        if name not in known:
            continue
        if name in cols:
            raise MalformedReport(
                f"El encabezado repite la columna «{text(cell)}». Deja una sola columna de "
                "cada tipo y envíame el archivo de nuevo.",
                f"column {name!r} repeated in the header",
            )
        cols[name] = (i, text(cell) or name)
    return cols


@dataclass(frozen=True)
class Line:
    """One row below the header, read by column name."""

    cells: Row
    n: int  # the sheet's row number, as Excel shows it
    cols: Columns

    def has(self, name: str) -> bool:
        return name in self.cols

    def raw(self, name: str) -> Any:
        if name not in self.cols:
            return None
        i = self.cols[name][0]
        return self.cells[i] if i < len(self.cells) else None

    def where(self, name: str) -> str:
        return f"la fila {self.n} ({self.cols[name][1]})"

    def read[T](self, name: str, conv: Callable[[Any, str], T]) -> T | None:
        """The cell converted, or None when the column is missing or the cell is blank."""
        value = self.raw(name)
        return None if text(value) is None else conv(value, self.where(name))

    def cents(self, name: str) -> int | None:
        return self.read(name, centavos)
