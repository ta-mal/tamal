"""TM-183: the back office records and lists production batches on the real API
(`/v1/inventory/production`, contract v0.27), against the database.

A salsa recipe that yields 2000 ml, producing 1.8 L, consumes the whole recipe once, adds 1800 ml
of salsa and has expected_qty 2000; 3.9 L is two batches (4000 expected, the recipe twice). The
batch cost is what was consumed over what came out. A kitchen login lists the batch with
`consumed = []` and a null cost and records nothing; a draft or non-sub recipe is 422; a key
replays without a second batch; a manager of one location stays at that location.
"""

from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO
from test_ingredients_route_db import INGREDIENTS, Inv

pytestmark = pytest.mark.db
PRODUCTION, RECIPES = "/v1/inventory/production", "/v1/recipes"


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
        rids = [
            r[0]
            for r in a.execute(
                "select id from public.recipe where produces_ingredient_id = any(%s)", (made.ids,)
            ).fetchall()
        ]
        batches = [
            r[0]
            for r in a.execute(
                "select id from public.production_batch where ingredient_id = any(%s)", (made.ids,)
            ).fetchall()
        ]
        a.execute("set session_replication_role = replica")
        a.execute("delete from public.production_batch_cost where production_batch_id = any(%s)",
                  (batches,))  # fmt: skip
        a.execute("delete from public.production_batch where id = any(%s)", (batches,))
        a.execute("delete from public.stock_movement where source_id = any(%s)", (batches,))
        a.execute("delete from public.stock_level where ingredient_id = any(%s)", (made.ids,))
        a.execute("delete from public.recipe_line where recipe_id = any(%s)", (rids,))
        a.execute("delete from public.recipe where id = any(%s)", (rids,))
        a.execute("delete from public.audit_log where entity_id = any(%s)", ([*rids, *batches],))
        a.execute("set session_replication_role = origin")
        made.cleanup()


class Salsa:
    def __init__(self, i: Inv) -> None:
        self.i = i
        self.flour = i.flour()["id"]
        i.price(self.flour, "0.02", "manual", date(2026, 1, 1))
        self.chile = i.ok(INGREDIENTS, {"name": i.name("Chile"), "base_unit": "g"})["id"]
        i.price(self.chile, "0.05", "manual", date(2026, 1, 1))
        self.salsa = i.ok(INGREDIENTS, {"name": i.name("Salsa"), "base_unit": "ml"})["id"]
        made = i.create(RECIPES, {
            "target_kind": "ingredient", "target_id": self.salsa, "yield_qty": "2000",
            "lines": [{"ingredient_id": self.flour, "qty": "500", "unit": "g"},
                      {"ingredient_id": self.chile, "qty": "100", "unit": "g"}]})  # fmt: skip
        assert made.status_code == 201, made.text
        self.recipe = made.json()["id"]

    def make(self, qty: str, unit: str = "l", user: UUID = OWNER, key: str | None = None,
             loc: UUID = CENTRO, recipe: str | None = None) -> Any:  # fmt: skip
        body = {"location_id": str(loc), "recipe_id": recipe or self.recipe,
                "produced": {"qty": qty, "unit": unit}}  # fmt: skip
        headers = {"Idempotency-Key": key} if key else {}
        return self.i.m.qr.api.post(
            PRODUCTION, json=body, headers={**self.i.m.qr.bearer(user), **headers}
        )

    def on_hand(self, ing: str) -> str:
        got = self.i.call("GET", f"/v1/inventory/stock?location_id={CENTRO}&limit=200").json()
        found = [x["on_hand"] for x in got["items"] if x["ingredient_id"] == ing]
        return found[0] if found else "0"


def count(i: Inv, table: str, ings: list[str]) -> int:
    got: int = i.m.qr.one(
        f"select count(*) from public.{table} where ingredient_id = any(%s)",
        ([UUID(x) for x in ings],),
    )
    return got


def test_a_batch_of_1_8_l_consumes_the_whole_recipe_once_and_costs_what_was_consumed(
    i: Inv,
) -> None:
    s = Salsa(i)
    made = s.make("1.8")
    assert made.status_code == 201, made.text
    b = made.json()
    assert (b["produced_qty"], b["expected_qty"], b["ingredient_id"]) == ("1800", "2000", s.salsa)
    out = {x["ingredient_id"]: x for x in b["consumed"]}
    assert {k: (v["kind"], v["qty_delta"], v["value"]) for k, v in out.items()} == {
        s.flour: ("production_out", "-500", -1000),
        s.chile: ("production_out", "-100", -500),
    }
    assert Decimal(b["unit_cost"]) == Decimal("0.008333")  # 15 pesos / 1800 ml
    assert (s.on_hand(s.salsa), s.on_hand(s.flour), s.on_hand(s.chile)) == ("1800", "-500", "-100")
    ledger = i.call("GET", f"/v1/inventory/movements?location_id={CENTRO}&kind=production_in")
    rows = [x for x in ledger.json()["items"] if x["ingredient_id"] == s.salsa]
    assert [(x["qty_delta"], x["unit_cost"], x["source"], x["source_id"]) for x in rows] == [
        ("1800", "0.008333", "production", b["id"])]  # fmt: skip
    listed = i.call("GET", f"{PRODUCTION}?location_id={CENTRO}&limit=200").json()["items"]
    assert b in listed
    assert i.audits(b["id"]) == ["production.recorded"]
    # the recipe's own cost did not change
    assert i.call("GET", f"{RECIPES}/{s.recipe}").json()["cost_per_yield_unit"] == "0.0075"


def test_3_9_l_is_two_batches_and_a_replay_writes_nothing_twice(i: Inv) -> None:
    s = Salsa(i)
    key = f"prod-{i.run}"
    first = s.make("3.9", key=key)
    again = s.make("3.9", key=key)
    assert (first.status_code, again.status_code, again.json()) == (201, 201, first.json())
    b = first.json()
    assert (b["produced_qty"], b["expected_qty"]) == ("3900", "4000")
    assert sorted(x["qty_delta"] for x in b["consumed"]) == ["-1000", "-200"]
    assert (s.on_hand(s.salsa), s.on_hand(s.flour)) == ("3900", "-1000")
    ids = [s.salsa, s.flour, s.chile]
    assert count(i, "stock_movement", ids) == 3
    assert error(s.make("1", key=key))[:2] == (409, "idempotency_conflict")
    tiny = s.make("100", "ml").json()  # at least one batch
    assert (tiny["produced_qty"], tiny["expected_qty"]) == ("100", "2000")


def test_a_kitchen_login_sees_the_batch_without_consumed_or_cost_and_records_nothing(
    i: Inv,
) -> None:
    s = Salsa(i)
    b = s.make("1.8").json()
    seen = i.call("GET", f"{PRODUCTION}?location_id={CENTRO}&limit=200", i.kitchen)
    assert seen.status_code == 200, seen.text
    mine = [x for x in seen.json()["items"] if x["id"] == b["id"]]
    assert mine == [{**b, "consumed": [], "unit_cost": None}]
    before = count(i, "production_batch", [s.salsa])
    assert s.make("1", user=i.kitchen).status_code == 403
    assert count(i, "production_batch", [s.salsa]) == before


def test_only_a_confirmed_sub_recipe_in_effect_and_a_positive_quantity(i: Inv) -> None:
    s = Salsa(i)
    dish = i.recipe(s.flour, None)  # a dish recipe (menu item), not a sub-recipe
    assert error(s.make("1", recipe=str(dish)))[0] == 422
    i.m.qr.admin.execute(
        "update public.recipe set status = 'draft' where id = %s", (UUID(s.recipe),)
    )
    assert error(s.make("1"))[0] == 422
    i.m.qr.admin.execute(
        "update public.recipe set status = 'confirmed' where id = %s", (UUID(s.recipe),)
    )
    assert error(s.make("0"))[0] == 422
    assert error(s.make("-1"))[0] == 422
    assert error(s.make("1", "caja"))[0] == 422
    assert s.make("1", recipe=str(UUID(int=7))).status_code == 422
    assert count(i, "production_batch", [s.salsa]) == 0


def test_a_manager_of_one_location_stays_there(i: Inv) -> None:
    s = Salsa(i)
    assert s.make("1", user=MANAGER).status_code == 201
    assert s.make("1", user=MANAGER, loc=POLANCO).status_code == 404
    assert i.call("GET", f"{PRODUCTION}?location_id={POLANCO}", MANAGER).status_code == 404
    assert s.make("1", loc=i.location2).status_code == 404
    assert i.call("GET", f"{PRODUCTION}?location_id={i.location2}").status_code == 404


def test_a_yield_override_takes_the_gross_quantity(i: Inv) -> None:
    s = Salsa(i)
    i.m.qr.admin.execute(
        "update public.recipe_line set yield_override_pct = 80"
        " where recipe_id = %s and ingredient_id = %s",
        (UUID(s.recipe), UUID(s.flour)),
    )
    b = s.make("2").json()
    got = {x["ingredient_id"]: x["qty_delta"] for x in b["consumed"]}
    assert got == {s.flour: "-625", s.chile: "-100"}  # 500 x 100 / 80


def test_a_sub_recipe_line_consumes_its_prepared_ingredient(i: Inv) -> None:
    s = Salsa(i)
    top = i.ok(INGREDIENTS, {"name": i.name("Salsa verde"), "base_unit": "ml"})["id"]
    made = i.create(RECIPES, {
        "target_kind": "ingredient", "target_id": top, "yield_qty": "1000",
        "lines": [{"ingredient_id": s.salsa, "qty": "200", "unit": "ml"},
                  {"ingredient_id": s.chile, "qty": "10", "unit": "g"}]})  # fmt: skip
    assert made.status_code == 201, made.text
    b = s.make("1", recipe=made.json()["id"]).json()
    assert {x["ingredient_id"]: x["qty_delta"] for x in b["consumed"]} == {
        s.salsa: "-200", s.chile: "-10"}  # fmt: skip
    assert b["ingredient_id"] == top and s.on_hand(top) == "1000"


def test_an_ingredient_without_a_price_leaves_the_cost_null(i: Inv) -> None:
    s = Salsa(i)
    i.m.qr.admin.execute(
        "delete from public.ingredient_price where ingredient_id = %s", (UUID(s.chile),)
    )
    b = s.make("2").json()
    assert b["unit_cost"] is None
    rows = i.call("GET", f"/v1/inventory/movements?location_id={CENTRO}&kind=production_in")
    mine = [x for x in rows.json()["items"] if x["ingredient_id"] == s.salsa]
    assert [(x["qty_delta"], x["unit_cost"], x["value"]) for x in mine] == [("2000", None, None)]
    assert (
        i.m.qr.one(
            "select count(*) from public.production_batch_cost c join public.production_batch b"
            " on b.id = c.production_batch_id where b.ingredient_id = %s",
            (UUID(s.salsa),),
        )
        == 0
    )


def test_a_recipe_without_yield_is_refused(i: Inv) -> None:
    s = Salsa(i)
    i.m.qr.admin.execute("update public.recipe set yield_qty = 0 where id = %s", (UUID(s.recipe),))
    assert error(s.make("1"))[:2] == (422, "validation_error")
    assert count(i, "production_batch", [s.salsa]) == 0


def test_a_future_time_and_an_archived_prepared_ingredient_are_refused(i: Inv) -> None:
    s = Salsa(i)
    body = {"location_id": str(CENTRO), "recipe_id": s.recipe,
            "produced": {"qty": "1", "unit": "l"},
            "produced_at": "2999-01-01T00:00:00Z"}  # fmt: skip
    answer = i.m.qr.api.post(PRODUCTION, json=body, headers=i.m.qr.bearer(OWNER))
    assert error(answer) == (422, "validation_error", ["produced_at"])
    assert i.call("DELETE", f"{INGREDIENTS}/{s.salsa}").status_code in (204, 409)
    i.m.qr.admin.execute(
        "update public.ingredient set is_active = false where id = %s", (UUID(s.salsa),)
    )
    assert error(s.make("1"))[:2] == (422, "validation_error")
