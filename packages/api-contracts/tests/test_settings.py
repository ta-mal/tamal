"""TM-305, contract v0.28.0: what a restaurant's settings may say and the pairing refusal."""

from decimal import Decimal as D
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from tamal_contracts import API_VERSION
from tamal_contracts.common import ErrorCode
from tamal_contracts.identity import TenantSettingsUpdate

CONTRACT = Path(__file__).parents[3] / "docs" / "tamal" / "03-api-contract.md"


def test_the_version_names_the_settings_gate() -> None:
    assert tuple(int(n) for n in API_VERSION.split(".")) >= (0, 28, 0)
    assert ErrorCode("settings_not_saved") is ErrorCode.settings_not_saved


def test_the_contract_text_lists_the_new_error_and_the_pairing_gate() -> None:
    text = " ".join(CONTRACT.read_text().split())
    assert "| 422 | `settings_not_saved` |" in text
    assert "Antes de vincular una tablet, guarda los ajustes del restaurante" in text


def test_the_contract_text_tells_a_caller_who_cannot_save_who_can() -> None:
    """TM-600, v0.28.1: a manager has `devices.manage` but not `settings.manage`."""
    assert tuple(int(n) for n in API_VERSION.split(".")) >= (0, 28, 1)
    text = " ".join(CONTRACT.read_text().split())
    assert (
        "Antes de vincular una tablet, el dueño o un administrador debe guardar los ajustes del "
        "restaurante (IVA, motivos y propinas)."
    ) in text


@pytest.mark.parametrize("rate", ["0.16", "0.08", "0.1600", "0.0800"])
def test_the_default_tax_rate_is_iva_16_or_the_border_zones_8(rate: str) -> None:
    assert TenantSettingsUpdate(default_tax_rate=D(rate)).default_tax_rate == D(rate)


@pytest.mark.parametrize("rate", ["0", "0.15", "0.5", "1", "0.161"])
def test_any_other_default_tax_rate_is_refused(rate: str) -> None:
    with pytest.raises(ValidationError, match="default_tax_rate"):
        TenantSettingsUpdate.model_validate({"default_tax_rate": rate})


@pytest.mark.parametrize(
    "body",
    [
        {"tip_presets_pct": ["-5"]},
        {"tip_presets_pct": ["101"]},
        {"tip_presets_pct": ["1"] * 11},
        {"card_fee_pct": "-1"},
        {"target_food_cost_pct": "150"},
        {"void_reasons": [{"code": "a", "label_es": "A"}] * 2},
        {"void_reasons": [{"code": f"c{n}", "label_es": "A"} for n in range(51)]},
        {"waste_reasons": [{"code": "a", "label_es": "x" * 121}]},
    ],
)
def test_settings_limits_keep_a_restaurants_document_small_and_sane(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        TenantSettingsUpdate.model_validate(body)


def test_leaving_the_rate_out_is_fine() -> None:
    update = TenantSettingsUpdate.model_validate({"tip_presets_pct": ["10"]})
    assert update.default_tax_rate is None
