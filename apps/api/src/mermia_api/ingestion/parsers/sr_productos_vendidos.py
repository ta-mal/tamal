"""Soft Restaurant "Productos vendidos" (items sold) report, xlsx export.

PROVISIONAL layout (01 section 3, SR 8 manual; the pilot's real export decides, MR-5): a title
block ("<restaurant> - <location>", "Productos vendidos ...", "Del dd/mm/yyyy al dd/mm/yyyy"), a
header row Clave | Descripción | Grupo | Cantidad | Precio | Importe | Descuento | Total in
pesos, one row per item, and a closing Total row.

Output: one item_daily batch. Money is centavos; Total = Importe - Descuento is the line's net
(IVA included, fixtures/README.md Definitions). The Total row becomes `totals`, which the loader
checks against the lines (03 B.5). The report has no item kind, so items keep the contract default
and the catalog decides.
"""

from __future__ import annotations

from decimal import Decimal

from openpyxl.workbook.workbook import Workbook

from mermia_api.ingestion.errors import MalformedReport
from mermia_api.ingestion.parsers._sr_common import (
    SEARCH_ROWS,
    find_table,
    is_number,
    is_total_label,
    location_hint,
    period,
    read_table,
)
from mermia_api.ingestion.xlsx import Row, centavos, norm, number, text
from mermia_contracts.batch import (
    Grain,
    IssueIn,
    ItemSalesIn,
    MenuItemIn,
    NormalizedBatch,
    Totals,
)
from mermia_contracts.db.models import IssueSeverity, SourceKind

PARSER = "sr.productos_vendidos@v1"
HEADER = ("clave", "descripcion", "grupo", "cantidad", "precio", "importe", "descuento", "total")
TITLE = "productos vendidos"
MAX_ROWS = 50_000  # far above a real day's menu; a small zip cannot unpack into a huge sheet
UNITS = Decimal("0.000001")


def _header_at(sheet_rows: list[Row]) -> int | None:
    for i, row in enumerate(sheet_rows[:SEARCH_ROWS]):
        if tuple(norm(c) for c in row[: len(HEADER)]) == HEADER:
            return i
    return None


def _table(wb: Workbook) -> tuple[str, int] | None:
    return find_table(wb, _header_at, TITLE, f"{TITLE} en general")


def matches(wb: Workbook) -> bool:
    return _table(wb) is not None


def _units(value: object, where: str) -> Decimal:
    units = number(value, where)
    if units != units.quantize(UNITS):
        raise MalformedReport(
            f"La cantidad {value} en {where} tiene más de seis decimales.",
            f"units with more than 6 decimals at {where}",
        )
    return units.quantize(UNITS)


def _is_total_row(clave: object, desc: object, cantidad: object, total: object) -> bool:
    """The closing row: Clave empty or "Total", the word Total, and numeric Cantidad and Total.
    An item that happens to be called "Total" has a Clave of its own, so it stays an item."""
    labelled = is_total_label(clave) or (norm(clave) == "" and is_total_label(desc))
    return labelled and is_number(cantidad) and is_number(total)


def parse(wb: Workbook) -> NormalizedBatch:
    found = _table(wb)
    if found is None:  # the registry calls parse only after matches
        raise MalformedReport("El reporte no tiene el formato esperado.", "header not found")
    sheet_name, h = found
    sheet_rows = read_table(wb, sheet_name, h, MAX_ROWS)
    title = sheet_rows[:h]
    batch_period = period(title)

    items: list[ItemSalesIn] = []
    menu: dict[str, MenuItemIn] = {}
    issues: list[IssueIn] = []
    totals: Totals | None = None
    seen: dict[str, int] = {}  # item identity -> first row, to refuse repeated items
    for n, row in enumerate(sheet_rows[h + 1 :], start=h + 2):
        cells = (*row, *(None,) * len(HEADER))[: len(HEADER)]
        if all(text(c) is None for c in cells):
            continue
        where = f"la fila {n}"
        clave, desc, grupo, cantidad, precio, importe, descuento, total = cells
        if totals is not None:
            # After Total only a text footer may follow ("Impreso el ..."). Numbers there mean
            # more items or another section, which would be loaded silently short.
            if cantidad is not None or total is not None:
                raise MalformedReport(
                    f"Encontré más datos después de la fila «Total» (en {where}). Envíame el "
                    "reporte con una sola tabla de productos.",
                    f"numeric row after Total at row {n}",
                )
            continue
        if _is_total_row(clave, desc, cantidad, total):
            totals = Totals(
                net_sales=centavos(total, f"la fila Total ({n})"),
                units=_units(cantidad, f"la fila Total ({n})"),
                lines=len(items),
            )
            continue
        name = text(desc)
        if name is None:
            raise MalformedReport(
                f"Falta la descripción del producto en {where}.", f"no description at row {n}"
            )
        gross = centavos(importe, where)
        discount = centavos(descuento or 0, where)
        net = centavos(total, where)
        if net != gross - discount:
            raise MalformedReport(
                f"En {where}, Total ({total}) no es Importe ({importe}) "
                f"menos Descuento ({descuento}).",
                f"total != importe - descuento at row {n}",
            )
        units = _units(cantidad, where)
        try:
            price_off = precio is not None and centavos(precio, where) * units != gross
        except MalformedReport:  # Precio only feeds this check: an odd price is a warning
            price_off = True
        if price_off:
            issues.append(
                IssueIn(
                    severity=IssueSeverity.warning,
                    code="sr.importe_mismatch",
                    message_es=f"En {where}, Cantidad por Precio no coincide con Importe.",
                    row_ref=str(n),
                )
            )
        # PROVISIONAL until the pilot export (MR-5): a repeated item is refused, since the
        # loader would store two rows for the same item and day and double its sales. If SR
        # repeats a Clave on purpose (one row per modifier, say), summing may be right instead.
        key = text(clave) or name
        if key in seen:
            raise MalformedReport(
                f"Las filas {seen[key]} y {n} repiten el producto «{key}». Envíame el reporte "
                "con una fila por producto.",
                f"item {key!r} repeated at rows {seen[key]} and {n}",
            )
        seen[key] = n
        menu.setdefault(key, MenuItemIn(external_id=text(clave), name=name, category=text(grupo)))
        items.append(
            ItemSalesIn(
                item_external_id=text(clave),
                item_name=name,
                period_from=batch_period.from_,
                period_to=batch_period.to,
                units=units,
                gross=gross,
                discount=discount,
                net=net,
            )
        )
    if totals is None:
        raise MalformedReport(
            "El reporte parece incompleto: no encontré la fila «Total».", "no Total row"
        )

    return NormalizedBatch(
        parser=PARSER,
        source_kind=SourceKind.sr_report,
        location_hint=location_hint(title),
        period=batch_period,
        grain=Grain.item_daily,
        totals=totals,
        menu_items=list(menu.values()),
        item_sales=items,
        issues=issues,
    )
