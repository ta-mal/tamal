"""TM-179: the back office reads and changes ingredients and storage areas on the real API
(`/v1/ingredients`, `/v1/storage-areas`, contract v0.27), against the database.

The owner makes "Harina" with a costal of 25000 g, a minimum and a storage area at a location and
reads back the same; a `kitchen` login reads it without a cost and writes nothing. The purchase
units and the levels are replaced by what a PATCH sends (one default, no repeated name, a minimum
under the maximum, an active area of the same location); the same values again change nothing and
write no audit row. An ingredient a confirmed recipe still in effect uses, and an area with
ingredients assigned, are `409` and change nothing. A manager of one location changes the levels
there and nothing else of the ingredient; another tenant's rows are `404`.
"""

from collections.abc import Iterator
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, TENANT

pytestmark = pytest.mark.db

INGREDIENTS, AREAS = "/v1/ingredients", "/v1/storage-areas"
COSTAL = {"name": "costal", "qty_base": "25000", "is_default": True}


class Inv:
    def __init__(self, m: Menu) -> None:
        self.m = m
        self.run = uuid4().hex[:8]
        self.ids: list[UUID] = []
        self.kitchen, self.kitchen_auth = uuid4(), uuid4()
        self.tenant2, self.location2 = uuid4(), uuid4()
        self.area2, self.ingredient2 = uuid4(), uuid4()
        self.recipes: list[UUID] = []
        a = m.qr.admin
        a.execute("insert into public.app_user (id, name, auth_user_id) values (%s, %s, %s)",
                  (self.kitchen, f"Cocina {self.run}", self.kitchen_auth))  # fmt: skip
        a.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
            " values (%s, %s, 'kitchen', null, true)",
            (TENANT, self.kitchen),
        )
        m.qr.auth[self.kitchen] = self.kitchen_auth
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.tenant (id, name) values (%s, %s)",
            (self.tenant2, f"TM-179 {self.run}"),
        )
        a.execute(
            "insert into public.location (id, tenant_id, name, timezone)"
            " values (%s, %s, 'Ajena', 'America/Mexico_City')",
            (self.location2, self.tenant2),
        )
        a.execute(
            "insert into public.storage_area (id, tenant_id, location_id, name)"
            " values (%s, %s, %s, 'Ajena')",
            (self.area2, self.tenant2, self.location2),
        )
        a.execute(
            "insert into public.ingredient (id, tenant_id, name, base_unit)"
            " values (%s, %s, 'Ajeno', 'g')",
            (self.ingredient2, self.tenant2),
        )
        a.execute("set session_replication_role = origin")

    def name(self, text: str) -> str:
        return f"{text} {self.run}"

    def call(self, method: str, url: str, user: UUID = OWNER, **kw: Any) -> Any:
        return self.m.call(method, url, user, **kw)

    def create(
        self, url: str, body: dict[str, Any], user: UUID = OWNER, key: str | None = None
    ) -> Any:
        headers = {"Idempotency-Key": key} if key else {}
        answer = self.m.qr.api.post(url, json=body, headers={**self.m.qr.bearer(user), **headers})
        if answer.status_code == 201 and UUID(answer.json()["id"]) not in self.ids:
            self.ids.append(UUID(answer.json()["id"]))
        return answer

    def ok(self, url: str, body: dict[str, Any]) -> dict[str, Any]:
        answer = self.create(url, body)
        assert answer.status_code == 201, answer.text
        got: dict[str, Any] = answer.json()
        return got

    def area(self, location: UUID = CENTRO, name: str = "Almacén") -> dict[str, Any]:
        return self.ok(AREAS, {"location_id": str(location), "name": self.name(name)})

    def flour(self, area: str | None = None, **extra: Any) -> dict[str, Any]:
        levels = [{"location_id": str(CENTRO), "storage_area_id": area, "min_qty": "1000"}]
        return self.ok(
            INGREDIENTS,
            {"name": self.name("Harina"), "base_unit": "g", "purchase_units": [COSTAL],
             "levels": levels, **extra},
        )  # fmt: skip

    def patch(self, url: str, row: dict[str, Any], body: dict[str, Any], user: UUID = OWNER) -> Any:
        return self.call(
            "PATCH", f"{url}/{row['id']}", user, json={**body, "version": row["version"]}
        )

    def audits(self, entity: str) -> list[str]:
        rows = self.m.qr.admin.execute(
            "select action from public.audit_log where tenant_id = %s and entity_id = %s"
            " order by ts, id",
            (TENANT, UUID(entity)),
        ).fetchall()
        return [r[0] for r in rows]

    def price(self, ingredient: str, pesos: str, source: str, since: date) -> None:
        self.m.qr.admin.execute(
            "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
            " effective_from, source) values (%s, %s, %s, %s, %s)",
            (TENANT, UUID(ingredient), pesos, since, source),
        )

    def recipe(self, ingredient: str, effective_to: date | None) -> UUID:
        """A confirmed recipe of the menu's fish that uses the ingredient."""
        a = self.m.qr.admin
        rid = uuid4()
        a.execute(
            "insert into public.recipe (id, tenant_id, menu_item_id, recipe_version,"
            " effective_from, effective_to, yield_qty, status)"
            " values (%s, %s, %s, (select count(*) + 1 from public.recipe where menu_item_id = %s),"
            " '2026-01-01', %s, 1, 'confirmed')",
            (rid, TENANT, self.m.fish, self.m.fish, effective_to),
        )
        a.execute(
            "insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, qty_base)"
            " values (%s, %s, %s, 200)",
            (TENANT, rid, UUID(ingredient)),
        )
        self.recipes.append(rid)
        return rid

    def prepared(self, flour: str) -> str:
        """A prepared ingredient whose sub-recipe (1000 base units from 200 of `flour`) is in
        effect, and a dish recipe that uses the sub-recipe."""
        a = self.m.qr.admin
        prep, sub, dish = uuid4(), uuid4(), uuid4()
        self.ids.append(prep)
        a.execute(
            "insert into public.ingredient (id, tenant_id, name, base_unit, is_prepared)"
            " values (%s, %s, %s, 'ml', true)",
            (prep, TENANT, self.name("Salsa")),
        )
        for rid, kind, target in (
            (sub, "produces_ingredient_id", prep),
            (dish, "menu_item_id", self.m.fish),
        ):
            a.execute(
                f"insert into public.recipe (id, tenant_id, {kind}, recipe_version, effective_from,"
                f" yield_qty, status) values (%s, %s, %s, (select count(*) + 1 from public.recipe"
                f" where {kind} = %s), '2026-01-01', 1000, 'confirmed')",
                (rid, TENANT, target, target),
            )
            self.recipes.append(rid)
        a.execute(
            "insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, qty_base)"
            " values (%s, %s, %s, 200)",
            (TENANT, sub, UUID(flour)),
        )
        a.execute(
            "insert into public.recipe_line (tenant_id, recipe_id, sub_recipe_id, qty_base)"
            " values (%s, %s, %s, 10)",
            (TENANT, dish, sub),
        )
        return str(prep)

    def cleanup(self) -> None:
        a = self.m.qr.admin
        a.execute("set session_replication_role = replica")
        ours = [*self.ids, self.area2, self.ingredient2]
        a.execute("delete from public.recipe_line where recipe_id = any(%s)", (self.recipes,))
        a.execute("delete from public.recipe where id = any(%s)", (self.recipes,))
        a.execute("delete from public.audit_log where entity_id = any(%s)", (ours,))
        a.execute(
            "delete from public.api_idempotency_key where user_id = any(%s)", ([OWNER, MANAGER],)
        )
        for table in ("ingredient_price", "ingredient_location", "unit_conversion"):
            a.execute(f"delete from public.{table} where ingredient_id = any(%s)", (ours,))
        a.execute("delete from public.unit_conversion where tenant_id = %s and from_unit = %s",
                  (TENANT, f"gl{self.run}"))  # fmt: skip
        a.execute("delete from public.ingredient where id = any(%s)", (ours,))
        a.execute("delete from public.storage_area where id = any(%s)", (ours,))
        a.execute("delete from public.membership where user_id = %s", (self.kitchen,))
        a.execute("delete from public.app_user where id = %s", (self.kitchen,))
        a.execute("delete from public.location where id = %s", (self.location2,))
        a.execute("delete from public.tenant where id = %s", (self.tenant2,))
        a.execute("set session_replication_role = origin")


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


def test_flour_comes_back_as_it_was_made_and_a_kitchen_login_reads_it_without_cost(i: Inv) -> None:
    area = i.area()
    flour = i.flour(area["id"])
    assert (flour["base_unit"], flour["yield_pct"], flour["is_prepared"]) == ("g", "100", False)
    assert flour["purchase_units"] == [COSTAL]
    assert flour["levels"] == [
        {"location_id": str(CENTRO), "storage_area_id": area["id"], "min_qty": "1000",
         "max_qty": None, "tolerance_pct": None}
    ]  # fmt: skip
    assert i.call("GET", f"{INGREDIENTS}/{flour['id']}").json() == flour
    assert flour["current_cost"] is None  # no price yet
    i.price(flour["id"], "0.02", "manual", date(2026, 1, 1))
    assert i.call("GET", f"{INGREDIENTS}/{flour['id']}").json()["current_cost"] == "0.02"
    seen = i.call("GET", f"{INGREDIENTS}/{flour['id']}", i.kitchen)
    assert seen.status_code == 200, seen.text
    assert seen.json() == {**flour, "current_cost": None}  # quantities, no cost
    assert i.call("GET", f"{AREAS}/{area['id']}", i.kitchen).status_code == 200
    for method, url, body in (
        ("POST", INGREDIENTS, {"name": "X", "base_unit": "g"}),
        ("PATCH", f"{INGREDIENTS}/{flour['id']}", {"name": "Y"}),
        ("DELETE", f"{INGREDIENTS}/{flour['id']}", None),
        ("POST", AREAS, {"location_id": str(CENTRO), "name": "X"}),
    ):
        assert i.call(method, url, i.kitchen, json=body).status_code == 403
    listed = i.call("GET", f"{INGREDIENTS}?limit=200").json()["items"]
    assert flour["id"] in {x["id"] for x in listed}
    assert i.audits(flour["id"]) == ["ingredient.created"]


def test_a_key_replays_the_answer_and_a_patch_replaces_the_lists(i: Inv) -> None:
    body = {"name": i.name("Frijol"), "base_unit": "g"}
    first = i.create(INGREDIENTS, body, key=f"k-{i.run}")
    again = i.create(INGREDIENTS, body, key=f"k-{i.run}")
    assert (first.status_code, again.json()) == (201, first.json())
    other = i.create(INGREDIENTS, {**body, "name": i.name("Otro")}, key=f"k-{i.run}")
    assert error(other)[:2] == (409, "idempotency_conflict")

    area = i.area()
    flour = i.flour(area["id"])
    caja = {"name": "caja", "qty_base": "12000", "is_default": False}
    patched = i.patch(INGREDIENTS, flour, {"purchase_units": [caja, COSTAL], "yield_pct": "92.5"})
    assert patched.status_code == 200, patched.text
    got = patched.json()
    assert got["version"] == flour["version"] + 1 and got["yield_pct"] == "92.5"
    assert [u["name"] for u in got["purchase_units"]] == ["caja", "costal"]
    same = i.patch(INGREDIENTS, got, {"purchase_units": [COSTAL, caja], "yield_pct": "92.5"})
    assert same.json()["version"] == got["version"]  # the same values change nothing
    assert i.audits(flour["id"]) == ["ingredient.created", "ingredient.updated"]
    stale = i.patch(INGREDIENTS, flour, {"name": i.name("Tarde")})
    assert error(stale)[:2] == (409, "version_conflict")

    gone = i.patch(INGREDIENTS, got, {"levels": []})  # a location no longer sent is deleted
    assert gone.json()["levels"] == [] and gone.json()["purchase_units"] == got["purchase_units"]
    cleared = i.patch(INGREDIENTS, gone.json(), {"category": "Secos", "default_supplier_id": None})
    assert cleared.json()["category"] == "Secos"
    nulled = i.patch(INGREDIENTS, cleared.json(), {"name": None})
    assert error(nulled) == (422, "validation_error", ["name"])


def test_the_lists_are_checked_before_anything_is_written(i: Inv) -> None:
    area, other = i.area(), i.area(POLANCO, "Bodega")
    flour = i.flour(area["id"])
    two = [COSTAL, {"name": "bulto", "qty_base": "1", "is_default": True}]
    twice = [COSTAL, {"name": "COSTAL", "qty_base": "1"}]
    own = [{"name": "g", "qty_base": "1"}]  # the base unit is not a purchase unit
    for units in (two, twice, own):
        r = i.patch(INGREDIENTS, flour, {"purchase_units": units})
        assert error(r) == (422, "validation_error", ["purchase_units"])
    level = {"location_id": str(CENTRO), "storage_area_id": area["id"]}
    for levels, field in (
        ([{**level, "min_qty": "10", "max_qty": "5"}], "max_qty"),
        ([{**level, "storage_area_id": other["id"]}], "storage_area_id"),  # another location's
        ([{**level, "storage_area_id": str(uuid4())}], "storage_area_id"),
        ([level, level], "levels"),
    ):
        r = i.patch(INGREDIENTS, flour, {"levels": levels})
        assert error(r) == (422, "validation_error", [field])
    r = i.call("DELETE", f"{AREAS}/{area['id']}")  # it is assigned
    assert r.status_code == 409
    gone = i.call("PATCH", f"{AREAS}/{other['id']}", json={"is_active": False})
    assert gone.status_code == 200
    r = i.patch(INGREDIENTS, flour, {"levels": [{**level, "storage_area_id": other["id"]}]})
    assert error(r)[0] == 422  # an archived area
    assert i.call("GET", f"{INGREDIENTS}/{flour['id']}").json()["version"] == flour["version"]
    assert i.audits(flour["id"]) == ["ingredient.created"]
    bad = i.create(
        INGREDIENTS, {"name": i.name("Mala"), "base_unit": "g", "default_supplier_id": str(uuid4())}
    )
    assert error(bad)[:2] == (404, "not_found")  # TM-2223: as another restaurant's


def test_an_ingredient_a_live_recipe_uses_and_an_area_with_ingredients_are_409(i: Inv) -> None:
    area = i.area()
    flour = i.flour(area["id"])
    i.recipe(flour["id"], None)
    for answer in (
        i.call("DELETE", f"{INGREDIENTS}/{flour['id']}"),
        i.patch(INGREDIENTS, flour, {"is_active": False}),
    ):
        assert error(answer)[:2] == (409, "conflict")
        assert answer.json()["error"]["message_es"]
    assert i.call("GET", f"{INGREDIENTS}/{flour['id']}").json()["is_active"] is True
    assert error(i.call("DELETE", f"{AREAS}/{area['id']}"))[:2] == (409, "conflict")

    old = i.flour(area["id"])  # its only recipe ended yesterday
    i.recipe(old["id"], date.today() - timedelta(days=2))
    assert i.call("DELETE", f"{INGREDIENTS}/{old['id']}").status_code == 204
    assert i.call("DELETE", f"{INGREDIENTS}/{old['id']}").status_code == 204  # again: no change
    assert i.audits(old["id"]) == ["ingredient.created", "ingredient.archived"]
    assert old["id"] not in {x["id"] for x in i.call("GET", INGREDIENTS).json()["items"]}
    shown = i.call("GET", f"{INGREDIENTS}?include_inactive=true&limit=200").json()["items"]
    assert old["id"] in {x["id"] for x in shown}

    free = i.area(name="Libre")
    assert i.call("DELETE", f"{AREAS}/{free['id']}").status_code == 204
    taken = i.create(AREAS, {"location_id": str(CENTRO), "name": area["name"]})
    assert error(taken)[:2] == (409, "conflict")


def test_a_manager_of_one_location_and_another_tenants_rows(i: Inv) -> None:
    area, far = i.area(), i.area(POLANCO, "Lejos")
    flour = i.flour(area["id"])
    refused = i.create(INGREDIENTS, {"name": i.name("Sal"), "base_unit": "g"}, MANAGER)
    assert refused.status_code == 403  # an ingredient is the same at every location
    renamed = i.patch(INGREDIENTS, flour, {"name": i.name("Otra")}, MANAGER)
    assert renamed.status_code == 403
    mine = i.patch(
        INGREDIENTS, flour, {"levels": [{"location_id": str(CENTRO), "min_qty": "5"}]}, MANAGER
    )
    assert mine.status_code == 200 and mine.json()["levels"][0]["min_qty"] == "5"
    outside = {"location_id": str(POLANCO), "min_qty": "5"}
    assert i.patch(INGREDIENTS, mine.json(), {"levels": [outside]}, MANAGER).status_code == 404
    assert i.call("GET", f"{AREAS}/{far['id']}", MANAGER).status_code == 404
    assert i.call("PATCH", f"{AREAS}/{far['id']}", MANAGER, json={"name": "x"}).status_code == 404
    assert i.create(AREAS, {"location_id": str(POLANCO), "name": "x"}, MANAGER).status_code == 404
    mine_area = {"location_id": str(CENTRO), "name": i.name("Mío")}
    assert i.create(AREAS, mine_area, MANAGER).status_code == 201
    for method, url in (
        ("GET", f"{INGREDIENTS}/{i.ingredient2}"),
        ("PATCH", f"{INGREDIENTS}/{i.ingredient2}"),
        ("DELETE", f"{INGREDIENTS}/{i.ingredient2}"),
        ("GET", f"{AREAS}/{i.area2}"),
        ("DELETE", f"{AREAS}/{i.area2}"),
    ):
        body = {"name": "x"} if method == "PATCH" else None
        assert i.call(method, url, json=body).status_code == 404, (method, url)
    other_loc = {"location_id": str(i.location2), "name": "x"}
    assert i.create(AREAS, other_loc).status_code == 404


def test_price_history_needs_costing_and_shows_the_change(i: Inv) -> None:
    flour = i.flour()
    url = f"{INGREDIENTS}/{flour['id']}/price-history"
    i.price(flour["id"], "0.020000", "cfdi", date(2026, 1, 1))
    i.price(flour["id"], "0.025000", "nota", date(2026, 2, 1))
    i.price(flour["id"], "0.010000", "benchmark", date(2026, 3, 1))  # not a price paid
    points = i.call("GET", url).json()["items"]
    assert [
        (p["effective_from"], p["unit_price"], p["source"], p["change_pct"]) for p in points
    ] == [
        ("2026-01-01", "0.02", "cfdi", None),
        ("2026-02-01", "0.025", "photo", "25"),
    ]
    assert i.call("GET", url, i.kitchen).status_code == 403
    assert i.call("GET", f"{INGREDIENTS}/{uuid4()}/price-history").status_code == 404


def test_a_quantity_converts_by_the_base_unit_a_purchase_unit_or_a_global_conversion(
    i: Inv,
) -> None:
    flour = i.flour()
    a = i.m.qr.admin
    a.execute(
        "insert into public.unit_conversion (tenant_id, from_unit, to_unit, factor)"
        " values (%s, %s, 'g', 1000)",
        (TENANT, f"gl{i.run}"),
    )

    def factor(unit: str) -> Any:
        row = a.execute("select app.unit_factor(%s, %s)", (UUID(flour["id"]), unit)).fetchone()
        assert row is not None
        return row[0]

    assert (factor("g"), factor("costal"), factor(f"gl{i.run}")) == (1, 25000, 1000)
    with pytest.raises(psycopg.errors.InvalidParameterValue):
        factor("caja")


def test_a_prepared_ingredient_costs_its_sub_recipe_and_a_dish_using_it_blocks_the_archive(
    i: Inv,
) -> None:
    flour = i.flour()
    i.price(flour["id"], "0.02", "manual", date(2026, 1, 1))
    prep = i.prepared(flour["id"])
    got = i.call("GET", f"{INGREDIENTS}/{prep}").json()
    assert (got["is_prepared"], got["current_cost"]) == (True, "0.004")  # 200 g x $0.02 / 1000 ml
    assert i.call("GET", f"{INGREDIENTS}/{prep}", i.kitchen).json()["current_cost"] is None
    assert error(i.call("DELETE", f"{INGREDIENTS}/{prep}"))[:2] == (409, "conflict")
