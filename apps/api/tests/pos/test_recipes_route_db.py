"""TM-180: the back office reads and writes recipes and sub-recipes on the real API (`/v1/recipes`,
contract v0.27), against the database.

A taco with a salsa sub-recipe costs the sum of its parts; a new version closes the previous one
and a past date is refused; a cycle A -> B -> A is `422` in Spanish and writes nothing; the same
recipe again writes nothing; a kitchen login reads and writes nothing (recipes are costing data).
"""

from collections.abc import Iterator
from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import MANAGER, TENANT
from test_ingredients_route_db import INGREDIENTS, Inv

pytestmark = pytest.mark.db
RECIPES = "/v1/recipes"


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
        a = m.qr.admin
        ours = [*made.ids, m.fish]
        rows = a.execute(
            "select id from public.recipe where menu_item_id = any(%s)"
            " or produces_ingredient_id = any(%s)",
            (ours, ours),
        ).fetchall()
        rids = [r[0] for r in rows]
        a.execute("set session_replication_role = replica")
        a.execute("delete from public.recipe_line where recipe_id = any(%s)", (rids,))
        a.execute("delete from public.recipe where id = any(%s)", (rids,))
        a.execute("delete from public.audit_log where entity_id = any(%s)", (rids,))
        a.execute("delete from public.dish_cost_snapshot where menu_item_id = %s", (m.fish,))
        a.execute("set session_replication_role = origin")
        made.cleanup()


def ingredient(i: Inv, name: str, unit: str, pesos: str | None = None) -> str:
    row = i.ok(INGREDIENTS, {"name": i.name(name), "base_unit": unit})
    if pesos:
        i.price(row["id"], pesos, "manual", date(2026, 1, 1))
    return str(row["id"])


def line(ing: str, qty: str, unit: str) -> dict[str, str]:
    return {"ingredient_id": ing, "qty": qty, "unit": unit}


def recipe(
    i: Inv, kind: str, target: str | UUID, lines: list[Any], key: str | None = None, **extra: Any
) -> Any:
    body = {"target_kind": kind, "target_id": str(target), "yield_qty": "1", "lines": lines}
    return i.create(RECIPES, {**body, **extra}, key=key)


def today(i: Inv) -> date:
    # a recipe's today: the business day, with its cutoff (#1495)
    got: date = i.m.qr.one("select app.price_today(%s)", (TENANT,))
    return got


def test_taco_with_a_salsa_costs_the_sum_and_the_sub_recipe_is_a_pointer(i: Inv) -> None:
    tomato = ingredient(i, "Tomate", "g", "0.02")
    chile = ingredient(i, "Chile", "g", "0.05")
    tortilla = ingredient(i, "Tortilla", "pza", "2")
    salsa = ingredient(i, "Salsa", "ml")
    made = recipe(i, "ingredient", salsa, [line(tomato, "0.5", "kg"), line(chile, "100", "g")],
                  yield_qty="1000")  # fmt: skip
    assert made.status_code == 201, made.text
    sub = made.json()
    assert (sub["target_kind"], sub["recipe_version"], sub["cost_per_yield_unit"]) == (
        "ingredient", 1, "0.015")  # fmt: skip
    assert sub["lines"][0]["qty_base"] == "500"  # 0.5 kg in grams
    assert (sub["lines"][0]["qty"], sub["lines"][0]["unit"]) == ("0.5", "kg")  # as captured
    assert i.call("GET", f"{INGREDIENTS}/{salsa}").json()["is_prepared"] is True

    taco = recipe(i, "menu_item", i.m.fish, [line(tortilla, "2", "pza"), line(salsa, "30", "ml")])
    assert taco.status_code == 201, taco.text
    got = taco.json()
    assert Decimal(got["cost_per_yield_unit"]) == Decimal("4.45")  # 2 x 2.00 + 30 ml x 0.015
    assert [x["cost"] for x in got["lines"]] == [400, 45]
    assert got["lines"][1]["ingredient_id"] == salsa  # a sub-recipe shows as its ingredient
    pointer = i.m.qr.one("select sub_recipe_id from public.recipe_line where id = %s",
                         (UUID(got["lines"][1]["id"]),))  # fmt: skip
    assert pointer == UUID(sub["id"])
    assert i.call("GET", f"{RECIPES}/{got['id']}").json() == got
    listed = i.call("GET", f"{RECIPES}?target_kind=menu_item&target_id={i.m.fish}").json()
    assert [x["id"] for x in listed["items"]] == [got["id"]]
    assert i.audits(got["id"]) == ["recipe.created"]
    # a kitchen login holds inventory.read but not costing.read: recipes are costing data
    for method, url in (("GET", RECIPES), ("GET", f"{RECIPES}/{got['id']}")):
        assert i.call(method, url, i.kitchen).status_code == 403
    mine = {"target_kind": "menu_item", "target_id": str(i.m.fish), "yield_qty": "1"}
    kitchen = i.call(
        "POST", RECIPES, i.kitchen, json={**mine, "lines": [line(tortilla, "1", "pza")]}
    )
    assert kitchen.status_code == 403
    # a manager of one location is not scoped over every location, which a recipe needs
    scoped = i.call("POST", RECIPES, MANAGER, json={
        "target_kind": "menu_item", "target_id": str(i.m.fish), "yield_qty": "1",
        "lines": [line(tortilla, "1", "pza")]})  # fmt: skip
    assert scoped.status_code == 403


def test_a_new_version_closes_the_previous_and_the_same_recipe_writes_nothing(i: Inv) -> None:
    tortilla = ingredient(i, "Tortilla", "pza", "2")
    now = today(i)
    first = recipe(i, "menu_item", i.m.fish, [line(tortilla, "2", "pza")]).json()
    again = recipe(i, "menu_item", i.m.fish, [line(tortilla, "2", "pza")])
    assert again.json()["id"] == first["id"]  # nothing changed: no new version, no audit row
    later = now + timedelta(days=3)
    second = recipe(
        i, "menu_item", i.m.fish, [line(tortilla, "3", "pza")], effective_from=str(later)
    )
    assert second.status_code == 201, second.text
    assert second.json()["recipe_version"] == 2
    assert i.call("GET", f"{RECIPES}/{first['id']}").json()["effective_to"] == str(
        later - timedelta(days=1)
    )
    assert i.audits(first["id"]) == ["recipe.created"]

    def in_effect(day: date) -> list[int]:
        got = i.call("GET", f"{RECIPES}?target_id={i.m.fish}&as_of={day}").json()["items"]
        return [x["recipe_version"] for x in got]

    assert (in_effect(now), in_effect(later)) == ([1], [2])
    past = recipe(
        i,
        "menu_item",
        i.m.fish,
        [line(tortilla, "4", "pza")],
        effective_from=str(now - timedelta(days=1)),
    )
    assert error(past) == (422, "validation_error", ["effective_from"])
    before_it = recipe(
        i,
        "menu_item",
        i.m.fish,
        [line(tortilla, "4", "pza")],
        effective_from=str(now + timedelta(days=1)),
    )
    assert error(before_it) == (422, "validation_error", ["effective_from"])  # v2 starts after it
    key, start = f"r-{i.run}", str(later + timedelta(days=1))
    one = recipe(
        i, "menu_item", i.m.fish, [line(tortilla, "5", "pza")], effective_from=start, key=key
    )
    two = recipe(
        i, "menu_item", i.m.fish, [line(tortilla, "5", "pza")], effective_from=start, key=key
    )
    assert (one.status_code, two.json()) == (201, one.json())


def test_a_second_version_the_same_day_wins_and_a_draft_closes_nothing(i: Inv) -> None:
    tortilla = ingredient(i, "Tortilla", "pza", "2")
    now = today(i)
    first = recipe(i, "menu_item", i.m.fish, [line(tortilla, "2", "pza")]).json()
    second = recipe(i, "menu_item", i.m.fish, [line(tortilla, "3", "pza")]).json()
    assert second["recipe_version"] == 2 and second["effective_to"] is None
    assert i.call("GET", f"{RECIPES}/{first['id']}").json()["effective_to"] == str(now)
    got = i.call("GET", f"{RECIPES}?target_id={i.m.fish}").json()["items"]
    assert [x["recipe_version"] for x in got] == [2]
    soon = str(now + timedelta(days=1))
    draft = recipe(
        i, "menu_item", i.m.fish, [line(tortilla, "9", "pza")], status="draft", effective_from=soon
    )
    assert draft.json()["status"] == "draft"
    assert (
        i.call("GET", f"{RECIPES}/{second['id']}").json()["effective_to"] is None
    )  # closed nothing
    # a confirmed version that starts later makes an AI change proposed before it stale
    recipe(
        i,
        "menu_item",
        i.m.fish,
        [line(tortilla, "4", "pza")],
        effective_from=str(now + timedelta(days=5)),
    )
    version = i.m.qr.one("select app.pending_base_version('recipe.upsert', %s, '{}')", (i.m.fish,))
    assert version == -1


def test_a_cycle_a_b_a_is_422_in_spanish_and_writes_nothing(i: Inv) -> None:
    tomato = ingredient(i, "Tomate", "g", "0.02")
    a, b = ingredient(i, "Base A", "g"), ingredient(i, "Base B", "g")
    assert recipe(i, "ingredient", b, [line(tomato, "1", "g")]).status_code == 201
    assert recipe(i, "ingredient", a, [line(b, "1", "g")]).status_code == 201
    cycle = recipe(i, "ingredient", b, [line(a, "1", "g")])
    assert error(cycle) == (422, "validation_error", ["lines[0].ingredient_id"])
    assert "contendría a sí misma" in cycle.json()["error"]["message_es"]
    selfie = recipe(i, "ingredient", a, [line(a, "1", "g")])
    assert error(selfie)[:2] == (422, "validation_error")
    versions = i.m.qr.one(
        "select count(*) from public.recipe where produces_ingredient_id = %s", (UUID(b),)
    )
    assert versions == 1


def test_lines_and_targets_the_catalog_refuses(i: Inv) -> None:
    tomato = ingredient(i, "Tomate", "g", "0.02")
    bad_unit = recipe(i, "menu_item", i.m.fish, [line(tomato, "1", "pinch")])
    assert error(bad_unit) == (422, "validation_error", ["lines[0].unit"])
    archived = ingredient(i, "Viejo", "g")
    assert i.call("DELETE", f"{INGREDIENTS}/{archived}").status_code == 204
    gone = recipe(i, "menu_item", i.m.fish, [line(archived, "1", "g")])
    assert error(gone) == (422, "validation_error", ["lines[0].ingredient_id"])
    other = recipe(i, "ingredient", i.ingredient2, [line(tomato, "1", "g")])
    assert other.status_code == 404  # another tenant's ingredient is not found
    nobody = recipe(
        i, "menu_item", "00000000-0000-4000-8000-000000000000", [line(tomato, "1", "g")]
    )
    assert nobody.status_code == 404
    count = i.m.qr.one("select count(*) from public.recipe where menu_item_id = %s", (i.m.fish,))
    assert count == 0
