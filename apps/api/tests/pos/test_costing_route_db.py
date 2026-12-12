"""TM-188: the back office reads what each dish costs on the real API (`/v1/costing/dishes`,
contract v0.27), against the database.

The demo dishes give the mock's cost, net price, margin and over-target flag; a dish with no recipe
or an unpriced line is `missing` with a null cost, never 0; moving the target from 32 to 28 flips
a dish over target and gives it a suggested price that is a multiple of $5 and at least the exact
price; a kitchen login (no costing.read) gets 403; another tenant's location is 404.
"""

import json
from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from menu_rig import Menu, menu_rig
from pairing_rig import CENTRO, TENANT
from test_ingredients_route_db import Inv

from mermia_fixtures import demo

pytestmark = pytest.mark.db
DISHES = "/v1/costing/dishes"


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


@pytest.fixture
def i(m: Menu) -> Iterator[Inv]:
    made = Inv(m)
    try:
        yield made
    finally:
        made.cleanup()


def listed(i: Inv, query: str = "", user: UUID | None = None) -> list[dict[str, Any]]:
    answer = i.call(
        "GET", f"{DISHES}?location_id={CENTRO}&limit=200{query}", *([user] if user else [])
    )
    assert answer.status_code == 200, answer.text
    items: list[dict[str, Any]] = answer.json()["items"]
    return items


def test_demo_dishes_give_the_mocks_numbers_and_a_dish_without_recipe_is_missing(i: Inv) -> None:
    by_name = {d["name"]: d for d in listed(i)}
    checked = 0
    for item in demo.MENU_ITEMS:
        want, got = demo.dish_cost(item), by_name[item.name]
        assert (got["price"], got["price_net"]) == (want.price, want.price_net), item.name
        if want.cost is None:
            assert (got["cost"], got["margin"], got["food_cost_pct"]) == (None, None, None)
            assert (got["confidence"], got["over_target"], got["suggested_price"]) == (
                "missing", False, None)  # fmt: skip
            continue
        checked += 1
        assert (got["cost"], got["margin"], got["over_target"]) == (
            want.cost, want.margin, want.over_target), item.name  # fmt: skip
        assert got["confidence"] in ("confirmed", "estimated")  # the engine's, not the mock's
        if got["over_target"]:
            exact = (
                Decimal(got["cost"]) * 100 / Decimal(got["target_food_cost_pct"]) * Decimal("1.16")
            )
            assert got["suggested_price"] % 500 == 0 and got["suggested_price"] >= exact
        else:
            assert got["suggested_price"] is None
    assert checked >= 10
    assert Decimal(by_name["Tacos al pastor (orden de 3)"]["target_food_cost_pct"]) == 32
    over = listed(i, "&over_target=true")
    assert over and all(d["over_target"] for d in over)
    page = i.call("GET", f"{DISHES}?location_id={CENTRO}&limit=2").json()
    assert len(page["items"]) == 2 and page["next_cursor"]


def test_the_target_comes_from_the_tenants_setting(i: Inv) -> None:
    a = i.m.qr.admin
    saved = i.m.qr.one("select settings from public.tenant where id = %s", (TENANT,))
    name = "Tacos de longaniza (orden de 3)"  # 28.8 % of its net price

    def dish() -> dict[str, Any]:
        return {d["name"]: d for d in listed(i)}[name]

    try:
        before = dish()
        assert (before["over_target"], before["suggested_price"]) == (False, None)
        a.execute(
            "update public.tenant set settings = %s where id = %s",
            (json.dumps({**saved, "target_food_cost_pct": "28"}), TENANT),
        )
        after = dish()
        assert Decimal(after["target_food_cost_pct"]) == 28 and after["over_target"] is True
        exact = Decimal(after["cost"]) * 100 / 28 * Decimal("1.16")
        assert after["suggested_price"] % 500 == 0 and after["suggested_price"] >= exact
        assert after["suggested_price"] - exact < 500
    finally:
        a.execute(
            "update public.tenant set settings = %s where id = %s", (json.dumps(saved), TENANT)
        )


def test_detail_has_the_lines_and_an_unpriced_line_makes_the_dish_missing(i: Inv) -> None:
    flour = i.flour()["id"]
    i.recipe(flour, None)
    fish = i.m.fish

    def detail(user: UUID | None = None, loc: UUID = CENTRO, item: UUID = fish) -> Any:
        return i.call("GET", f"{DISHES}/{item}?location_id={loc}", *([user] if user else []))

    got = detail().json()
    assert (got["confidence"], got["cost"], got["margin"], got["over_target"]) == (
        "missing", None, None, False)  # fmt: skip
    assert got["recipe_id"] is not None and got["suggested_price"] is None
    assert [(c["ingredient_id"], c["cost"], c["share_pct"]) for c in got["components"]] == [
        (flour, None, None)]  # fmt: skip

    i.price(flour, "0.02", "manual", date(2026, 1, 1))  # 200 g x 0.02 = $4.00
    got = detail().json()
    assert got["cost"] == 400 and got["confidence"] == "estimated"
    assert got["margin"] == got["price_net"] - 400
    (line,) = got["components"]
    assert (line["cost"], Decimal(line["share_pct"]), line["unit_cost"]) == (
        400,
        Decimal(100),
        "0.02",
    )
    assert got["as_of"] == str(i.m.qr.one("select app.business_today(%s)", (CENTRO,)))

    assert detail(i.kitchen).status_code == 403
    assert i.call("GET", f"{DISHES}?location_id={CENTRO}", i.kitchen).status_code == 403
    assert detail(item=uuid4()).status_code == 404
    assert detail(loc=i.location2).status_code == 404  # another tenant's location
