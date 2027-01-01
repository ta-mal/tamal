"""TM-188: the back office reads what each dish costs on the real API (`/v1/costing/dishes`,
contract v0.27), against the database.

The demo dishes give the mock's cost, net price, margin and over-target flag; a dish with no recipe
or an unpriced line is `missing` with a null cost, never 0; moving the target from 32 to 28 flips
a dish over target and gives it a suggested price that is a multiple of $5 and at least the exact
price; a kitchen login (no costing.read) gets 403; another tenant's location is 404.
"""

import json
from collections.abc import Iterator
from datetime import date, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from menu_rig import Menu, menu_rig
from pairing_rig import CENTRO, MANAGER, POLANCO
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
        want, got = (
            demo.dish_cost(item, (demo.SETTINGS.target_food_cost_pct, "restaurant")),
            by_name[item.name],
        )
        assert (got["price"], got["price_net"]) == (want.price, want.price_net), item.name
        if want.cost is None:
            assert (got["cost"], got["margin"], got["food_cost_pct"]) == (None, None, None)
            assert (got["confidence"], got["over_target"], got["suggested_price"]) == (
                "missing",
                False,
                None,
            )
            continue
        checked += 1
        assert (got["cost"], got["margin"], got["over_target"]) == (
            want.cost,
            want.margin,
            want.over_target,
        ), item.name
        assert got["margin_after_card_fee"] == want.margin_after_card_fee, item.name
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


class Own:
    """A tenant of its own (an owner, a location, a dish costing $4.00 at 1500 gross, one
    uncategorized dish and one near-free dish), so a target can change without touching the seed."""

    def __init__(self, i: Inv) -> None:
        self.i = i
        self.tenant, self.loc, self.cat = uuid4(), uuid4(), uuid4()
        self.user, self.auth = uuid4(), uuid4()
        self.dish, self.bare, self.free = uuid4(), uuid4(), uuid4()
        self.ing, self.recipe = uuid4(), uuid4()
        a = i.m.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.tenant (id, name) values (%s, %s)", (self.tenant, f"TM-188 {i.run}")
        )
        a.execute(
            "insert into public.location (id, tenant_id, name, timezone)"
            " values (%s, %s, 'Propia', 'America/Mexico_City')",
            (self.loc, self.tenant),
        )
        a.execute(
            "insert into public.app_user (id, name, auth_user_id) values (%s, %s, %s)",
            (self.user, f"Dueño {i.run}", self.auth),
        )
        a.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids,"
            " all_locations) values (%s, %s, 'owner', null, true)",
            (self.tenant, self.user),
        )
        a.execute(
            "insert into public.menu_category (id, tenant_id, name) values (%s, %s, 'Todo')",
            (self.cat, self.tenant),
        )
        for item, name, category, price in (
            (self.dish, "Plato", self.cat, 1500),
            (self.bare, "Sin categoría", None, 1500),
            (self.free, "Casi gratis", self.cat, 30),
        ):
            a.execute(
                "insert into public.menu_item (id, tenant_id, name, category_id, kind)"
                " values (%s, %s, %s, %s, 'dish')",
                (item, self.tenant, name, category),
            )
            a.execute(
                "insert into public.menu_item_price (tenant_id, location_id, menu_item_id,"
                " price_gross, effective_from) values (%s, %s, %s, %s, '2026-01-01')",
                (self.tenant, self.loc, item, price),
            )
        a.execute(
            "insert into public.ingredient (id, tenant_id, name, base_unit)"
            " values (%s, %s, 'Sal', 'g')",
            (self.ing, self.tenant),
        )
        a.execute(
            "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
            " effective_from, source) values (%s, %s, 0.02, '2026-01-01', 'manual')",
            (self.tenant, self.ing),
        )
        for item, qty in ((self.dish, 200), (self.free, 200), (self.bare, 200)):
            rid = uuid4()
            a.execute(
                "insert into public.recipe (id, tenant_id, menu_item_id, recipe_version,"
                " effective_from, yield_qty, status) values (%s, %s, %s, 1, '2026-01-01', 1,"
                " 'confirmed')",
                (rid, self.tenant, item),
            )
            a.execute(
                "insert into public.recipe_line (tenant_id, recipe_id, ingredient_id,"
                " qty_base) values (%s, %s, %s, %s)",
                (self.tenant, rid, self.ing, qty),
            )
        a.execute("set session_replication_role = origin")
        i.m.qr.auth[self.user] = self.auth

    def target(self, pct: str) -> None:
        self.i.m.qr.admin.execute(
            "update public.tenant set settings = %s where id = %s",
            (json.dumps({"target_food_cost_pct": pct}), self.tenant),
        )

    def settings(self, **kv: str) -> None:
        self.i.m.qr.admin.execute(
            "update public.tenant set settings = %s where id = %s", (json.dumps(kv), self.tenant)
        )

    def get(self, url: str, user: UUID | None = None) -> Any:
        return self.i.call("GET", url, user or self.user)

    def cleanup(self) -> None:
        a = self.i.m.qr.admin
        a.execute("set session_replication_role = replica")
        for table in ("dish_cost_snapshot", "recipe_line", "recipe", "menu_item_price"):
            a.execute(f"delete from public.{table} where tenant_id = %s", (self.tenant,))
        for table in ("ingredient_price", "ingredient", "menu_item", "menu_category", "location"):
            a.execute(f"delete from public.{table} where tenant_id = %s", (self.tenant,))
        a.execute("delete from public.sync_change where tenant_id = %s", (self.tenant,))
        a.execute("delete from public.audit_log where tenant_id = %s", (self.tenant,))
        a.execute("delete from public.membership where tenant_id = %s", (self.tenant,))
        a.execute("delete from public.app_user where id = %s", (self.user,))
        a.execute("delete from public.tenant where id = %s", (self.tenant,))
        a.execute("set session_replication_role = origin")


@pytest.fixture
def own(i: Inv) -> Iterator[Own]:
    made = Own(i)
    try:
        yield made
    finally:
        made.cleanup()


def test_the_target_comes_from_the_tenants_setting(own: Own) -> None:
    def dish() -> dict[str, Any]:
        items = own.get(f"{DISHES}?location_id={own.loc}").json()["items"]
        found: dict[str, Any] = {d["name"]: d for d in items}["Plato"]
        return found

    before = dish()  # $4.00 of a 1293 net: 30.9 % against the default 32
    assert (before["cost"], before["over_target"], before["suggested_price"]) == (400, False, None)
    assert Decimal(before["target_food_cost_pct"]) == 32
    own.target("28")
    after = dish()
    assert Decimal(after["target_food_cost_pct"]) == 28 and after["over_target"] is True
    exact = Decimal(400) * 100 / 28 * Decimal("1.16")
    assert after["suggested_price"] % 500 == 0 and after["suggested_price"] >= exact
    assert after["suggested_price"] - exact < 500


def test_the_target_is_the_dishs_own_else_its_categorys_else_the_restaurants(own: Own) -> None:
    """#1236: set through the menu routes, read through the costing routes; null falls back."""
    plato, cat = f"/v1/menu/items/{own.dish}", f"/v1/menu/categories/{own.cat}"

    def target() -> tuple[Decimal, str, bool]:
        items = own.get(f"{DISHES}?location_id={own.loc}").json()["items"]
        d = {x["name"]: x for x in items}["Plato"]  # 30.9 % of its net price
        return Decimal(d["target_food_cost_pct"]), d["target_source"], d["over_target"]

    def patch(url: str, value: str | None, user: UUID | None = None) -> Any:
        return own.i.call("PATCH", url, user or own.user, json={"target_food_cost_pct": value})

    assert target() == (Decimal(32), "restaurant", False)
    done = patch(cat, "28")
    assert done.status_code == 200 and Decimal(done.json()["target_food_cost_pct"]) == 28
    assert target() == (Decimal(28), "category", True)
    done = patch(plato, "35")
    assert done.status_code == 200 and Decimal(done.json()["target_food_cost_pct"]) == 35
    assert target() == (Decimal(35), "dish", False)
    got = own.i.call("GET", f"/v1/menu/items/{own.dish}", own.user).json()
    assert Decimal(got["target_food_cost_pct"]) == 35
    detail = own.get(f"{DISHES}/{own.dish}?location_id={own.loc}").json()
    assert (Decimal(detail["target_food_cost_pct"]), detail["target_source"]) == (
        Decimal(35),
        "dish",
    )
    listed_cat = own.i.call("GET", "/v1/menu/categories", own.user).json()["items"]
    assert [Decimal(c["target_food_cost_pct"]) for c in listed_cat] == [28]
    assert patch(plato, None).json()["target_food_cost_pct"] is None  # null clears
    assert target() == (Decimal(28), "category", True)
    assert patch(cat, None).status_code == 200
    assert target() == (Decimal(32), "restaurant", False)
    own.target("30")
    assert target() == (Decimal(30), "restaurant", True)


def test_a_target_over_100_or_not_a_number_is_422_and_a_waiter_cannot_set_one(own: Own) -> None:
    for bad in ("101", "-1", "abc"):
        for url in (f"/v1/menu/items/{own.dish}", f"/v1/menu/categories/{own.cat}"):
            answer = own.i.call("PATCH", url, own.user, json={"target_food_cost_pct": bad})
            assert answer.status_code == 422, (url, bad, answer.text)
    waiter, auth = uuid4(), uuid4()
    a = own.i.m.qr.admin
    a.execute(
        "insert into public.app_user (id, name, auth_user_id) values (%s, 'Mesero', %s)",
        (waiter, auth),
    )
    a.execute(
        "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
        " values (%s, %s, 'waiter', null, true)",
        (own.tenant, waiter),
    )
    own.i.m.qr.auth[waiter] = auth
    try:
        for url in (f"/v1/menu/items/{own.dish}", f"/v1/menu/categories/{own.cat}"):
            answer = own.i.call("PATCH", url, waiter, json={"target_food_cost_pct": "20"})
            assert answer.status_code == 403, (url, answer.text)
    finally:
        a.execute("delete from public.membership where user_id = %s", (waiter,))
        a.execute("delete from public.app_user where id = %s", (waiter,))
    stored = own.i.m.qr.one(
        "select target_food_cost_pct from public.menu_item where id = %s", (own.dish,)
    )
    assert stored is None


def test_margin_after_card_fee_follows_only_the_card_fee_setting(own: Own) -> None:
    def dish() -> dict[str, Any]:
        items = own.get(f"{DISHES}?location_id={own.loc}").json()["items"]
        found: dict[str, Any] = {d["name"]: d for d in items}["Plato"]
        return found

    own.settings(card_fee_pct="3.5")  # 1500 gross, net 1293, cost 400: fee 1500 x 3.5 % x 1.16 = 61
    first = dish()
    assert first["margin_after_card_fee"] == 1293 - 400 - 61
    own.settings(card_fee_pct="0")
    second = dish()
    assert second["margin_after_card_fee"] == first["margin"] == 893
    own.settings(card_fee_pct="10")
    third = dish()
    assert third["margin_after_card_fee"] == 1293 - 400 - 174
    keep = (
        "price",
        "price_net",
        "cost",
        "margin",
        "food_cost_pct",
        "over_target",
        "suggested_price",
    )
    assert all(first[k] == second[k] == third[k] for k in keep)


def test_a_116_dish_at_16_percent_and_a_missing_cost(own: Own) -> None:
    a = own.i.m.qr.admin
    a.execute(
        "update public.menu_item_price set price_gross = 11600 where menu_item_id = %s", (own.dish,)
    )
    a.execute(
        "update public.ingredient_price set unit_price_net = 0.175 where ingredient_id = %s",
        (own.ing,),
    )
    own.settings(card_fee_pct="3.5")
    got = {d["name"]: d for d in own.get(f"{DISHES}?location_id={own.loc}").json()["items"]}[
        "Plato"
    ]
    # net 10000, cost 200 x 0.175 = 35 pesos, fee 116 x 3.5 % x 1.16 = 4.71
    assert (got["price"], got["price_net"], got["cost"]) == (11600, 10000, 3500)
    assert got["margin_after_card_fee"] == 10000 - 3500 - 471 == 6029
    a.execute(
        "delete from public.recipe_line where recipe_id in"
        " (select id from public.recipe where menu_item_id = %s)",
        (own.dish,),
    )
    a.execute("delete from public.recipe where menu_item_id = %s", (own.dish,))
    gone = {d["name"]: d for d in own.get(f"{DISHES}?location_id={own.loc}").json()["items"]}[
        "Plato"
    ]
    assert (gone["cost"], gone["margin_after_card_fee"]) == (None, None)


def test_an_uncategorized_dish_is_listed_and_a_near_free_dish_has_no_pct(own: Own) -> None:
    answer = own.get(f"{DISHES}?location_id={own.loc}")
    assert answer.status_code == 200, answer.text
    by_name = {d["name"]: d for d in answer.json()["items"]}
    assert set(by_name) == {"Plato", "Casi gratis", "Sin categoría"}
    bare = by_name["Sin categoría"]  # TM-629: no category, a recipe: it has its cost
    assert (bare["category_id"], bare["cost"], bare["price"]) == (None, 400, 1500)
    free = by_name["Casi gratis"]  # cost 400 on a net of 26: over 1000 %
    assert (free["cost"], free["food_cost_pct"], free["over_target"]) == (400, None, False)
    assert free["suggested_price"] is None


def test_a_new_price_or_iva_moves_the_profit_the_same_day(own: Own) -> None:
    """TM-2064: the day's snapshot keeps the cost; the price without IVA is the one of now."""
    own.i.m.qr.admin.execute(
        "insert into public.dish_cost_snapshot (tenant_id, menu_item_id, location_id, date, cost,"
        " price_net, margin, food_cost_pct, confidence) values"
        " (%s, %s, %s, app.business_today(%s), 450, 1293, 843, 34.8028, 'confirmed')",
        (own.tenant, own.dish, own.loc, own.loc),
    )
    own.settings(card_fee_pct="0", target_food_cost_pct="30")

    def dish() -> dict[str, Any]:
        url = f"{DISHES}/{own.dish}?location_id={own.loc}"
        listed = own.get(f"{DISHES}?location_id={own.loc}").json()["items"]
        found: dict[str, Any] = {d["name"]: d for d in listed}["Plato"]
        detail = own.get(url).json()
        assert {k: detail[k] for k in found} == found
        return found

    def patch(**body: Any) -> None:
        body |= {"location_id": str(own.loc)}
        answer = own.i.call("PATCH", f"/v1/menu/items/{own.dish}", own.user, json=body)
        assert answer.status_code == 200, answer.text

    was = dish()  # 450 is the snapshot's cost; the recipe of now would say 400
    assert (was["price_net"], was["cost"], was["margin"]) == (1293, 450, 843)
    assert was["over_target"] and was["suggested_price"] is not None
    patch(price=3000)
    now = dish()
    assert (now["price"], now["price_net"], now["cost"]) == (3000, 2586, 450)
    assert now["margin"] == now["margin_after_card_fee"] == 2136
    assert Decimal(now["food_cost_pct"]) == Decimal("17.4014")
    assert (now["over_target"], now["suggested_price"]) == (False, None)
    patch(tax_rate="0")
    free = dish()
    assert (free["price"], free["price_net"], free["margin"]) == (3000, 3000, 2550)
    assert Decimal(free["food_cost_pct"]) == 15


def test_a_past_day_keeps_the_price_it_had(own: Own) -> None:
    a = own.i.m.qr.admin
    a.execute(
        "update public.menu_item_price set effective_to = '2026-06-30' where menu_item_id = %s",
        (own.dish,),
    )
    a.execute(
        "insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross,"
        " tax_rate, effective_from) values (%s, %s, %s, 3000, 0, '2026-07-01')",
        (own.tenant, own.loc, own.dish),
    )
    for day, net in (("2026-06-30", 1293), ("2026-07-01", 3000)):
        got = own.get(f"{DISHES}/{own.dish}?location_id={own.loc}&as_of={day}").json()
        assert (got["price_net"], got["margin"]) == (net, net - 400), day


def test_an_extra_is_not_a_dish(own: Own) -> None:
    """TM-2064: an imported extra with a price is not listed in Costos."""
    own.i.m.qr.admin.execute(
        "update public.menu_item set kind = 'modifier' where id = %s", (own.bare,)
    )
    items = own.get(f"{DISHES}?location_id={own.loc}").json()["items"]
    assert {d["name"] for d in items} == {"Plato", "Casi gratis"}
    assert own.get(f"{DISHES}/{own.bare}?location_id={own.loc}").status_code == 404


def test_the_category_filter_leaves_the_uncategorized_dish_out_and_its_detail_works(
    own: Own,
) -> None:
    got = own.get(f"{DISHES}?location_id={own.loc}&category_id={own.cat}").json()["items"]
    assert {d["name"] for d in got} == {"Plato", "Casi gratis"}
    assert all(d["category_id"] == str(own.cat) for d in got)
    detail = own.get(f"{DISHES}/{own.bare}?location_id={own.loc}")
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert (body["category_id"], body["cost"], len(body["components"])) == (None, 400, 1)


def test_another_tenants_dish_and_a_scoped_users_other_location_are_404(i: Inv, own: Own) -> None:
    mine = i.call("GET", f"{DISHES}/{own.dish}?location_id={CENTRO}")  # owner of the seed tenant
    assert mine.status_code == 404
    assert i.call("GET", f"{DISHES}/{uuid4()}?location_id={POLANCO}", MANAGER).status_code == 404
    assert i.call("GET", f"{DISHES}?location_id={POLANCO}", MANAGER).status_code == 404


def test_as_of_after_the_business_day_is_422(own: Own) -> None:
    ok = own.get(f"{DISHES}/{own.dish}?location_id={own.loc}")
    assert ok.status_code == 200, ok.text
    future = date.fromisoformat(ok.json()["as_of"]) + timedelta(days=1)
    bad = own.get(f"{DISHES}/{own.dish}?location_id={own.loc}&as_of={future}")
    assert bad.status_code == 422, bad.text
    assert bad.json()["error"]["details"][0]["field"] == "as_of"


def test_detail_has_the_lines_and_an_unpriced_line_makes_the_dish_missing(i: Inv) -> None:
    flour = i.flour()["id"]
    i.recipe(flour, None)
    fish = i.m.fish

    def detail(user: UUID | None = None, loc: UUID = CENTRO, item: UUID = fish) -> Any:
        return i.call("GET", f"{DISHES}/{item}?location_id={loc}", *([user] if user else []))

    got = detail().json()
    assert (got["confidence"], got["cost"], got["margin"], got["over_target"]) == (
        "missing",
        None,
        None,
        False,
    )
    assert got["recipe_id"] is not None and got["suggested_price"] is None
    assert [(c["ingredient_id"], c["cost"], c["share_pct"]) for c in got["components"]] == [
        (flour, None, None)
    ]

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
