"""TM-161: the real snapshot of the seeded demo restaurant is the mock's (TM-124: one seed for the
mock API and the local database). What differs on purpose is left out: the cursor and the time
(the server's), the settings' `min_app_version` (the server's setting) and the PIN verifiers (the
seed sets no PIN: the server seals pin keys with its own secret). The seed saves the demo
settings whole, so voids and discounts have reasons to pick from."""

from collections.abc import Iterator
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from route_rig import Clock, auth, client

from mermia_fixtures import demo
from mermia_fixtures import tamal as t
from mermia_fixtures.seed_tamal import device_token
from tamal_contracts.catalog import ModifierGroup
from tamal_contracts.sync import PosSnapshot

pytestmark = pytest.mark.db

SAME = ("tenant", "location", "menu_categories", "menu_items", "modifier_groups", "areas",
        "tables", "stations", "open_orders", "open_shifts", "cash_movements")  # fmt: skip
# shift_orders: the same orders, but the seed stores them through the push's SQL, which makes the
# writing device the owner of each new payment and keeps lines in its own order; the mock does
# neither. Compared by id only.


def _no_effects(group: ModifierGroup) -> ModifierGroup:
    options = [o.model_copy(update={"ingredient_effects": []}) for o in group.options]
    return group.model_copy(update={"options": options})


@pytest.fixture
def api(db_url: str) -> Iterator[TestClient]:
    with client(db_url, Clock(today=demo.TODAY)) as c:
        yield c


@pytest.mark.parametrize("key", [d.key for d in t.DEVICES])
def test_the_seeded_devices_snapshot_is_the_mocks(api: TestClient, key: str) -> None:
    answer = api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(demo.LOC)},
        headers=auth(device_token(key)),
    )
    assert answer.status_code == 200, answer.text
    real, mock = PosSnapshot.model_validate(answer.json()), demo.snapshot()
    assert all(not o.ingredient_effects for g in real.modifier_groups for o in g.options)
    mock = mock.model_copy(  # the real server sends no recipe quantities to a device
        update={"modifier_groups": [_no_effects(g) for g in mock.modifier_groups]}
    )
    for field in SAME:
        mine, theirs = getattr(real, field), getattr(mock, field)
        if isinstance(theirs, list):
            mine = sorted(mine, key=lambda x: x.id)
            theirs = sorted(theirs, key=lambda x: x.id)
        assert mine == theirs, field
    assert {o.id for o in real.shift_orders} == {o.id for o in mock.shift_orders}
    assert real.shift_orders
    least = {"min_app_version": real.settings.min_app_version}
    assert real.settings == mock.settings.model_copy(update=least)
    assert real.settings.default_tax_rate == Decimal("0.16")
    assert real.settings.void_reasons and real.settings.discount_reasons
    assert real.settings.tip_presets_pct
    people = [p.model_copy(update={"pin": None}) for p in real.staff]
    assert sorted(people, key=lambda p: p.id) == sorted(mock.staff, key=lambda p: p.id)
