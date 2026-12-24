"""TM-212: the text of an alert says what its `data` says, as the app writes it."""

import pytest

from tamal_contracts.alerts import alert_text
from tamal_contracts.finance import AlertKind as K


@pytest.mark.parametrize(
    ("kind", "data", "title", "body"),
    [
        (
            K.low_stock,
            {"name": "Aguacate", "base_unit": "g", "on_hand": "2500", "min_qty": "4000"},
            "Queda poco: Aguacate",
            "Hay 2.5 kg. Tu mínimo es 4 kg.",
        ),
        (
            K.low_stock,
            {"name": "Bolillo", "base_unit": "pza", "on_hand": "-3", "min_qty": "12.5"},
            "Queda poco: Bolillo",
            "Hay -3 pza. Tu mínimo es 12.5 pza.",
        ),
        *(
            (
                K.low_stock,
                {"name": "Arroz", "base_unit": unit, "on_hand": have, "min_qty": least},
                "Queda poco: Arroz",
                f"Hay {says[0]}. Tu mínimo es {says[1]}.",
            )
            for unit, have, least, says in [  # rounded they would read the same
                ("g", "9998", "10000", ("9,998 g", "10,000 g")),
                ("ml", "999.8", "1000", ("999.8 ml", "1,000 ml")),
                ("pza", "4.98", "5", ("4.98 pza", "5 pza")),
            ]
        ),
        (
            K.price_increase,
            {
                "name": "Bistec", "base_unit": "g", "old_unit_price": "0.1",
                "new_unit_price": "0.1255", "change_pct": "25.5",
            },
            "Subió de precio: Bistec",
            "De $100.00 a $125.50 por kg, 26% más.",
        ),
        (
            K.margin_breach,
            {
                "name": "Torta", "food_cost_pct": "38.04", "target_food_cost_pct": "32",
                "suggested_price": 129500,
            },
            "Margen bajo: Torta",
            "Deja 62%. Tu meta es 68%. Con un precio de $1,295.00 llega a su meta.",
        ),
        (
            K.margin_breach,
            {
                "name": "Torta", "food_cost_pct": "32.01", "target_food_cost_pct": "32",
                "suggested_price": None,
            },
            "Margen bajo: Torta",
            "Deja 67.9%. Tu meta es 68%.",
        ),
        (  # 04:59 in Mexico City is still the day before
            K.inventory_variance,
            {
                "closed_at": "2026-12-20T10:59:00+00:00", "missing_value": 42000,
                "missing": [{"name": "Res"}],
            },
            "Faltó en el conteo del 19 dic",
            "Faltaron $420.00, sobre todo Res.",
        ),
    ],
)  # fmt: skip
def test_the_text_of_each_kind(kind: K, data: dict[str, object], title: str, body: str) -> None:
    assert alert_text(kind, data) == (title, body)
