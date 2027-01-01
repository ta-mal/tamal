"""TM-2066: the cost that the dish's panel shows while its recipe is typed is the one the server
gives after saving. `fixtures/recipe_costs.json` has recipes with awkward numbers and what the
real API says of each (`GET /v1/costing/dishes/{id}`); the app's own test
(`apps/app/src/modules/admin/recipeRules.test.ts`) reaches the same centavos from the same file.
"""

import json
from pathlib import Path
from typing import Any

import pytest
from pairing_rig import CENTRO, OWNER
from test_ingredients_route_db import INGREDIENTS, Inv
from test_recipes_route_db import i, line, m, recipe  # noqa: F401  (the two fixtures)

pytestmark = pytest.mark.db
CASES = json.loads(
    (Path(__file__).parents[4] / "fixtures" / "recipe_costs.json").read_text(encoding="utf-8")
)


def served(i: Inv, case: dict[str, Any]) -> dict[str, Any]:  # noqa: F811
    """Saves the case as the panel does and reads what the dish costs."""
    ids: dict[str, str] = {}
    for x in case["ingredients"]:
        packs = [{"name": x["pack"][0], "qty_base": x["pack"][1]}] if "pack" in x else []
        body = {"name": i.name(x["key"]), "base_unit": x["base_unit"], "yield_pct": x["yield_pct"],
                "unit_cost": x["unit_cost"], "purchase_units": packs}  # fmt: skip
        ids[x["key"]] = i.ok(INGREDIENTS, body)["id"]

    def lines(of: list[list[str]]) -> list[dict[str, str]]:
        return [line(ids[key], qty, unit) for key, qty, unit in of]

    for p in case["preparations"]:
        body = {"name": i.name(p["key"]), "base_unit": p["base_unit"], "yield_pct": p["yield_pct"]}
        ids[p["key"]] = i.ok(INGREDIENTS, body)["id"]
        made = recipe(i, "ingredient", ids[p["key"]], lines(p["lines"]), yield_qty=p["makes"])
        assert made.status_code == 201, made.text
    dish = case["dish"]
    sold = i.m.patch(OWNER, i.m.fish, {"price": dish["price"], "tax_rate": dish["tax_rate"]})
    assert sold.status_code == 200, sold.text
    made = recipe(i, "menu_item", i.m.fish, lines(dish["lines"]), yield_qty=dish["portions"])
    assert made.status_code == 201, made.text
    got = i.call("GET", f"/v1/costing/dishes/{i.m.fish}?location_id={CENTRO}").json()
    fee = i.call("GET", "/v1/settings").json()["card_fee_pct"]
    return {
        "cost": got["cost"],
        "price_net": got["price_net"],
        "margin": got["margin"],
        "margin_after_card_fee": got["margin_after_card_fee"],
        "card_fee_pct": fee,
    }


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_server_gives_the_cost_of_the_case(i: Inv, case: dict[str, Any]) -> None:  # noqa: F811
    assert served(i, case) == case["served"]
