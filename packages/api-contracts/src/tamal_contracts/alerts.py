"""TM-212: `Alert.title_es` and `body_es`, written from `Alert.data` (contract section 6), for
whoever only shows text (a push, a summary). The app writes its own from `data`. The real API and
the mock share it, so both say the same."""

import datetime as dt
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from zoneinfo import ZoneInfo

from tamal_contracts.finance import AlertKind

_TITLE = {
    AlertKind.low_stock: "Queda poco",
    AlertKind.price_increase: "Subió de precio",
    AlertKind.inventory_variance: "Faltó en el conteo",
    AlertKind.margin_breach: "Margen bajo",
}
_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]


def _number(value: Decimal, places: int) -> str:
    text = f"{value.quantize(Decimal(1).scaleb(-places), ROUND_HALF_UP):,f}"
    return text.rstrip("0").rstrip(".") if places else text


def _tenth(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.1"), ROUND_HALF_UP)


def _have_and_least(have: str, least: str, unit: str) -> tuple[str, str]:
    """As people read them; with the decimals it takes when rounded they would say the same."""
    a, b, places = _qty(have, unit), _qty(least, unit), 0
    while a == b and places <= 6:
        a, b = (f"{_number(Decimal(q), places)} {unit}" for q in (have, least))
        places += 1
    return a, b


def _qty(text: str, unit: str) -> str:
    value = Decimal(text)
    # the unit follows the rounded number: 999.6 g is "1 kg", as in the app
    if unit != "pza" and abs(value).quantize(Decimal(1), ROUND_HALF_UP) >= 1000:
        return f"{_number(value / 1000, 2)} {_big(unit)}"
    return f"{_number(value, 1 if unit == 'pza' else 0)} {unit}"


def _big(unit: str) -> str:
    return {"g": "kg", "ml": "L"}.get(unit, unit)


def _money(centavos: Decimal | int) -> str:
    return f"${(Decimal(centavos) / 100).quantize(Decimal('0.01'), ROUND_HALF_UP):,f}"


def _day(instant: str) -> str:
    """The day of a count as the Conteos screen names it: Mexico City's, which begins at 5:00."""
    at = dt.datetime.fromisoformat(instant).astimezone(ZoneInfo("America/Mexico_City"))
    day = (at - dt.timedelta(hours=5)).date()
    return f"{day.day} {_MONTHS[day.month - 1]}"


NO_REASON = "Sin motivo."


def cash_difference_text(data: dict[str, Any]) -> tuple[str, str]:
    """#1998 (proposed, "falta-motivo"): "Caja de Mariana: falta $50.00" and the reason."""
    # TODO: #2017 an agent tool that reads alerts leaves out `staff_name` and `note`
    difference = int(data["difference"])
    word = "falta" if difference < 0 else "sobra"
    title = f"Caja de {data['staff_name']}: {word} {_money(abs(difference))}"
    return title, str(data.get("note") or NO_REASON)


def alert_text(kind: AlertKind, data: dict[str, Any]) -> tuple[str, str]:
    """(`title_es`, `body_es`)"""
    if kind is AlertKind.cash_difference:
        return cash_difference_text(data)
    if kind is AlertKind.inventory_variance:
        body = f"Faltaron {_money(data['missing_value'])}, sobre todo {data['missing'][0]['name']}."
        return f"{_TITLE[kind]} del {_day(data['closed_at'])}", body
    title = f"{_TITLE[kind]}: {data['name']}"
    if kind is AlertKind.margin_breach:
        goal = _tenth(100 - Decimal(data["target_food_cost_pct"]))
        # rounding never makes a dish below its goal read as on it, as in Recetas
        margin = min(_tenth(100 - Decimal(data["food_cost_pct"])), goal - Decimal("0.1"))
        body = f"Deja {_number(margin, 1)}%. Tu meta es {_number(goal, 1)}%."
        price = data.get("suggested_price")
        return title, body if price is None else (
            f"{body} Con un precio de {_money(price)} llega a su meta."
        )
    unit = data["base_unit"]
    if kind is AlertKind.low_stock:
        have, least = _have_and_least(data["on_hand"], data["min_qty"], unit)
        return title, f"Hay {have}. Tu mínimo es {least}."
    each = 100 if unit == "pza" else 100_000  # centavos per piece, kg or L
    old, new = (_money(Decimal(data[k]) * each) for k in ("old_unit_price", "new_unit_price"))
    pct = _number(Decimal(data["change_pct"]), 0)
    return title, f"De {old} a {new} por {_big(unit)}, {pct}% más."
