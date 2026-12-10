"""TM-152: the spec's members (email, optional phone) and the tax zone. No database."""

from typing import Any

import pytest
from pydantic import ValidationError

from mermia_api.admin.onboard import DEFAULT_SETTINGS, tenant_settings
from mermia_api.admin.spec import OnboardingSpec
from tamal_contracts.identity import TenantSettings


def spec(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "tenant": {"name": "Taquería La Prueba"},
        "locations": [{"name": "Centro", "closed_days": []}],
        "users": [{"name": "Rosa", "role": "owner", "email": "rosa@example.com"}],
    }
    return {**base, **over}


@pytest.mark.parametrize("role", ["owner", "manager"])
def test_an_owner_or_manager_needs_an_email(role: str) -> None:
    users = [
        {"name": "Rosa", "phone": "+525500000001", "role": "owner", "email": "a@example.com"},
        {"name": "Beto", "phone": "+525500000002", "role": role, "locations": "all"},
    ]
    with pytest.raises(ValidationError, match="needs an email"):
        OnboardingSpec.model_validate(spec(users=users))


def test_the_phone_is_optional_but_a_user_needs_a_phone_or_an_email() -> None:
    (owner,) = OnboardingSpec.model_validate(spec()).users
    assert owner.phone is None
    users = [*spec()["users"], {"name": "Ana", "role": "admin"}]
    with pytest.raises(ValidationError, match="a phone or an email"):
        OnboardingSpec.model_validate(spec(users=users))


def test_a_user_with_a_phone_still_gets_one() -> None:
    users = [{"name": "Rosa", "phone": "+52 55 0000 0001", "role": "owner", "email": "a@b.mx"}]
    (owner,) = OnboardingSpec.model_validate(spec(users=users)).users
    assert owner.phone == "+525500000001"


def test_the_tax_zone_defaults_to_general() -> None:
    assert OnboardingSpec.model_validate(spec()).tenant.tax_zone == "general"
    tenant = {"name": "X", "tax_zone": "border"}
    assert OnboardingSpec.model_validate(spec(tenant=tenant)).tenant.tax_zone == "border"
    with pytest.raises(ValidationError, match="tax_zone"):
        OnboardingSpec.model_validate(spec(tenant={"name": "X", "tax_zone": "north"}))


def test_the_default_settings_are_the_contracts_tenant_settings() -> None:
    parsed = TenantSettings.model_validate({**DEFAULT_SETTINGS, "version": 1})
    assert (str(parsed.default_tax_rate), str(parsed.target_food_cost_pct)) == ("0.16", "32")
    assert (str(parsed.card_fee_pct), str(parsed.variance_tolerance_pct)) == ("3.5", "3")
    assert [str(t) for t in parsed.tip_presets_pct] == ["10", "15", "20"]
    assert "version" not in DEFAULT_SETTINGS


def test_the_tax_zone_only_sets_the_default_tax_rate() -> None:
    assert tenant_settings("general")["default_tax_rate"] == "0.16"
    border = tenant_settings("border")
    assert border["default_tax_rate"] == "0.08"
    assert {k: v for k, v in border.items() if k != "default_tax_rate"} == {
        k: v for k, v in DEFAULT_SETTINGS.items() if k != "default_tax_rate"
    }
