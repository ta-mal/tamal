"""TM-184: a preparation has no stock, so `POST /v1/inventory/production` always answers `409` and
writes nothing; the batches recorded before (TM-183) still list, a kitchen login without what they
consumed or cost."""

from uuid import UUID, uuid4

import pytest
from expenses_rig import World, world_fixture  # noqa: F401  (the fixture `w`)

pytestmark = pytest.mark.db
PRODUCTION = "/v1/inventory/production"


def test_a_batch_is_refused_and_the_old_ones_still_list(w: World) -> None:
    t, batch = w.mine.tenant, uuid4()

    def one(sql: str, *args: object) -> UUID:
        got: UUID = w.one(sql + " returning id", *args)
        return got

    named = "insert into public.ingredient (tenant_id, name, base_unit, is_prepared)"
    salsa = one(f"{named} values (%s, 'Salsa', 'ml', true)", t)
    chile = one(f"{named} values (%s, 'Chile', 'g', false)", t)
    recipe = one(
        "insert into public.recipe (tenant_id, produces_ingredient_id, recipe_version, yield_qty,"
        " status) values (%s, %s, 1, 1000, 'confirmed')",
        t, salsa,
    )  # fmt: skip
    body = {"location_id": str(w.loc), "recipe_id": str(recipe),
            "produced": {"qty": "1", "unit": "ml"}}  # fmt: skip
    refused = w.api.post(PRODUCTION, json=body, headers=w.as_(w.mine))
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["message_es"] == (
        "Las preparaciones no llevan existencias: al vender se descuentan sus ingredientes."
    )
    kitchen = w.member("kitchen")
    assert w.api.post(PRODUCTION, json=body, headers=w.as_(kitchen)).status_code == 403
    assert w.one("select count(*) from public.production_batch where tenant_id = %s", t) == 0

    w.admin.execute(
        "insert into public.production_batch (id, tenant_id, location_id, recipe_id, ingredient_id,"
        " produced_qty, expected_qty, produced_at, created_by)"
        " values (%s, %s, %s, %s, %s, 900, 1000, now(), %s)",
        (batch, t, w.loc, recipe, salsa, w.mine.user),
    )
    w.admin.execute(
        "insert into public.production_batch_cost (tenant_id, location_id, production_batch_id,"
        " unit_cost) values (%s, %s, %s, 0.01)",
        (t, w.loc, batch),
    )
    w.admin.execute(
        "insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta,"
        " unit_cost, value, occurred_at, business_date, source_type, source_id, source_line_id)"
        " values (%s, %s, %s, 'production_out', -90, 0.1, -900, now(), current_date,"
        " 'production', %s, %s)",
        (t, w.loc, chile, batch, uuid4()),
    )
    url = f"{PRODUCTION}?location_id={w.loc}"
    (mine,) = w.api.get(url, headers=w.as_(w.mine)).json()["items"]
    assert (mine["produced_qty"], mine["unit_cost"], len(mine["consumed"])) == ("900", "0.01", 1)
    (seen,) = w.api.get(url, headers=w.as_(kitchen)).json()["items"]
    assert seen == {**mine, "consumed": [], "unit_cost": None}
    assert w.api.get(url, headers=w.as_(w.other)).status_code == 404
