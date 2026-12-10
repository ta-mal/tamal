"""#463: the back office edits menu items on the real API (`PATCH /v1/menu/items/{id}` for every
field, contract v0.22), against the database.

Rodrigo, the owner, renames the fish of the day and raises its price at Centro: `200`, the old price
ends yesterday and the new one starts today (past sales keep theirs), Polanco's price stays, one
audit row `menu_item.updated` with only what changed, and Centro's devices get it in their next
pull. Lupita, manager of Centro only, sets Centro's price of the fish every location sells, but may
not rename it (`403`) nor price it at Polanco (`404`). A value the catalog refuses is `422` and
changes nothing; a cashier never changes the menu.
"""

import logging
from collections.abc import Iterator
from decimal import Decimal
from uuid import uuid4

import pytest
from menu_rig import FISH_CENTRO, FISH_POLANCO, SPECIAL, Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO

from mermia_api.v1 import menu
from tamal_contracts.catalog import MenuItem

pytestmark = pytest.mark.db


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


def item(answer: object) -> MenuItem:
    assert getattr(answer, "status_code", None) == 200, getattr(answer, "text", answer)
    return MenuItem.model_validate(answer.json())  # type: ignore[attr-defined]


def test_the_owner_renames_the_fish_and_raises_its_price_at_centro(m: Menu) -> None:
    before = m.pulled(m.fish)
    body = {"name": "Pescado zarandeado", "price": 42000, "location_id": str(CENTRO)}
    got = item(m.patch(OWNER, m.fish, body))
    assert (got.name, got.price, got.version) == ("Pescado zarandeado", 42000, 2)
    assert m.prices(m.fish, CENTRO) == [
        (FISH_CENTRO, None, False, True),
        (42000, None, True, False),
    ]
    assert m.prices(m.fish, POLANCO) == [(FISH_POLANCO, None, False, False)]
    at = str(CENTRO)
    assert m.audits(m.fish) == [
        (
            OWNER,
            {"name": "Pescado del día", "at": {at: {"price": FISH_CENTRO}}},
            {"name": "Pescado zarandeado", "at": {at: {"price": 42000}}},
        )
    ]
    request = m.qr.one(
        "select request_id from public.audit_log where entity_id = %s and action = %s",
        (m.fish, "menu_item.updated"),
    )
    assert isinstance(request, str) and request
    assert m.pulled(m.fish) > before


def test_a_second_change_the_same_day_replaces_todays_price(m: Menu) -> None:
    centro = {"location_id": str(CENTRO)}
    assert item(m.patch(OWNER, m.fish, {"price": 42000, **centro})).price == 42000
    assert item(m.patch(OWNER, m.fish, {"price": 41000, **centro})).price == 41000
    assert m.prices(m.fish, CENTRO) == [
        (FISH_CENTRO, None, False, True),
        (41000, None, True, False),
    ]
    assert len(m.audits(m.fish)) == 2  # the audit keeps the 420 in between


def test_a_price_without_a_location_is_every_locations(m: Menu) -> None:
    got = item(m.patch(OWNER, m.fish, {"price": 45000}))
    assert got.price == 45000
    assert m.prices(m.fish, POLANCO)[-1] == (45000, None, True, False)
    (row,) = m.audits(m.fish)
    assert set(row[2]["at"]) == {str(CENTRO), str(POLANCO)}


def test_the_same_values_again_write_nothing(m: Menu) -> None:
    got = item(m.patch(OWNER, m.fish, {"name": "Pescado del día", "price": FISH_CENTRO,
                                       "location_id": str(CENTRO)}))  # fmt: skip
    assert got.version == 1
    assert m.audits(m.fish) == []
    assert len(m.prices(m.fish, CENTRO)) == 1


def test_an_old_version_changes_nothing(m: Menu) -> None:
    assert item(m.patch(OWNER, m.fish, {"name": "Uno"})).version == 2
    stale = m.patch(OWNER, m.fish, {"name": "Dos", "version": 1})
    assert stale.status_code == 409 and stale.json()["error"]["message_es"] == menu.CHANGED_ES
    assert item(m.patch(OWNER, m.fish, {"name": "Dos", "version": 2})).name == "Dos"


def test_lupita_prices_centro_but_may_not_rename_the_fish_or_price_polanco(
    m: Menu, caplog: pytest.LogCaptureFixture
) -> None:
    got = item(m.patch(MANAGER, m.fish, {"price": 39000, "location_id": str(CENTRO)}))
    assert got.price == 39000
    with caplog.at_level(logging.WARNING, logger=menu.__name__):
        renamed = m.patch(MANAGER, m.fish, {"name": "Otro"})
        everywhere = m.patch(MANAGER, m.fish, {"price": 1})
    assert error(renamed)[:2] == error(everywhere)[:2] == (403, "forbidden")
    refused = [
        r.getMessage() for r in caplog.records if "menu_item.write_refused" in r.getMessage()
    ]
    assert len(refused) == 2 and f"user={MANAGER}" in refused[0] and "Lupita" not in refused[0]
    polanco = m.patch(MANAGER, m.fish, {"price": 1, "location_id": str(POLANCO)})
    assert error(polanco)[:2] == (404, "not_found")
    assert m.prices(m.fish, POLANCO) == [(FISH_POLANCO, None, False, False)]
    assert len(m.audits(m.fish)) == 1


def test_lupita_edits_centros_own_special(m: Menu) -> None:
    body = {
        "name": "Especial de la casa",
        "sku": "ESP-1",
        "short_name": "Especial",
        "sort_order": 3,
    }
    got = item(m.patch(MANAGER, m.special, body))
    assert (got.name, got.sku, got.short_name, got.sort_order) == (
        "Especial de la casa", "ESP-1", "Especial", 3,
    )  # fmt: skip
    assert item(m.patch(MANAGER, m.special, {"sku": None})).sku is None
    assert got.price == SPECIAL


def test_the_special_is_sold_only_at_centro(m: Menu) -> None:
    answer = m.patch(OWNER, m.special, {"price": 1, "location_id": str(POLANCO)})
    assert error(answer) == (422, "validation_error", ["location_id"])
    renamed = m.patch(OWNER, m.special, {"name": "Otro", "location_id": str(POLANCO)})
    assert error(renamed) == (422, "validation_error", ["location_id"])
    assert m.audits(m.special) == []


def test_a_station_is_set_at_one_location(m: Menu) -> None:
    at_centro = {"station_id": str(m.grill), "location_id": str(CENTRO)}
    assert item(m.patch(OWNER, m.fish, at_centro)).station_id == m.grill
    wrong = m.patch(OWNER, m.fish, {"station_id": str(m.bar_polanco), "location_id": str(CENTRO)})
    assert error(wrong) == (422, "validation_error", ["station_id"])
    everywhere = m.patch(OWNER, m.fish, {"station_id": str(m.grill)})
    assert error(everywhere) == (422, "validation_error", ["station_id"])
    assert (
        item(m.patch(OWNER, m.fish, {"station_id": None, "location_id": str(CENTRO)})).station_id
        is None
    )


def test_sold_out_at_centro_only(m: Menu) -> None:
    centro = item(m.patch(OWNER, m.fish, {"is_available": False, "location_id": str(CENTRO)}))
    assert centro.is_available is False
    polanco = item(m.call("GET", f"/v1/menu/items/{m.fish}?location_id={POLANCO}", OWNER))
    assert polanco.is_available is True


def test_a_tax_rate_starts_today_and_null_is_the_tenants_default(m: Menu) -> None:
    centro = {"location_id": str(CENTRO)}
    got = item(m.patch(OWNER, m.fish, {"tax_rate": "0.08", **centro}))
    assert (str(got.tax_rate), got.price) == ("0.08", FISH_CENTRO)
    assert m.prices(m.fish, CENTRO)[-1][:3] == (FISH_CENTRO, Decimal("0.08"), True)
    back = item(m.patch(OWNER, m.fish, {"tax_rate": None, **centro}))
    assert str(back.tax_rate) in {"0.16", "0.1600"}


def test_the_modifier_groups_are_the_list_sent(m: Menu) -> None:
    got = item(m.patch(OWNER, m.fish, {"modifier_group_ids": [str(m.extras)]}))
    assert got.modifier_group_ids == [m.extras]
    twice = m.patch(OWNER, m.fish, {"modifier_group_ids": [str(m.extras), str(m.extras)]})
    assert error(twice) == (422, "validation_error", ["modifier_group_ids"])
    unknown = m.patch(OWNER, m.fish, {"modifier_group_ids": [str(uuid4())]})
    assert error(unknown) == (422, "validation_error", ["modifier_group_ids"])
    assert item(m.patch(OWNER, m.fish, {"modifier_group_ids": []})).modifier_group_ids == []


def test_an_unknown_category_is_refused_and_changes_nothing(m: Menu) -> None:
    answer = m.patch(OWNER, m.fish, {"category_id": str(uuid4()), "name": "Otro"})
    assert error(answer) == (422, "validation_error", ["category_id"])
    assert m.audits(m.fish) == []
    assert (
        m.qr.one("select name from public.menu_item where id = %s", (m.fish,)) == "Pescado del día"
    )


def test_a_category_of_another_location_is_refused(m: Menu) -> None:
    """Polanco's own category is not for Centro's special nor for a dish every location sells."""
    polanco = {"category_id": str(m.polanco_category)}
    for dish in (m.special, m.fish):
        assert error(m.patch(OWNER, dish, polanco)) == (422, "validation_error", ["category_id"])
    assert m.audits(m.special) == m.audits(m.fish) == []


def test_a_cashier_never_changes_the_menu(m: Menu) -> None:
    cashier = m.qr.cashier()
    assert error(m.patch(cashier, m.fish, {"name": "Otro"}))[:2] == (403, "forbidden")
    assert error(m.call("DELETE", f"/v1/menu/items/{m.fish}", cashier))[:2] == (403, "forbidden")
    create = {"name": "Agua", "category_id": str(m.category), "price": 3000}
    assert error(m.call("POST", "/v1/menu/items", cashier, json=create))[:2] == (403, "forbidden")
    assert m.audits(m.fish) == []
