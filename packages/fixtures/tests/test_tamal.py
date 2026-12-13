"""The Tamal side of the demo restaurant (TM-124): one restaurant, the awkward cases planted."""

from decimal import Decimal

from mermia_fixtures import build as b
from mermia_fixtures import restaurant as r
from mermia_fixtures import tamal as t


def _seed() -> dict[str, list[b.Row]]:
    return b.build()[0]


def test_what_the_seed_already_had_keeps_the_seeds_ids() -> None:
    seed = _seed()
    assert t.tenant_id() == seed["tenant"][0]["id"]
    assert t.location_id() in {row["id"] for row in seed["location"]}
    items = {row["external_id"]: row for row in seed["menu_item"]}
    for m in t.POS_MENU:
        assert items[m.code]["id"] == t.menu_item_id(m.code)
        assert items[m.code]["name"] == m.name
    prices = {
        (row["menu_item_id"], row["location_id"]): row["price_gross"]
        for row in seed["menu_item_price"]
    }
    for m in t.POS_MENU:
        assert prices[(t.menu_item_id(m.code), t.location_id())] == t.menu_price(m.code)
    ingredients = {row["id"] for row in seed["ingredient"]}
    assert {t.ingredient_id(k) for k in [*t.INGREDIENTS, r.SALSA_VERDE]} == ingredients
    assert {t.supplier_id(s.key) for s in r.SUPPLIERS} == {row["id"] for row in seed["supplier"]}
    recipes = {row["id"] for row in seed["recipe"]}
    assert {t.recipe_id(m.code) for m in t.POS_MENU if m.recipe} | {
        t.recipe_id(r.SALSA_VERDE)
    } == recipes
    staff = {row["id"]: row["display_name"] for row in seed["staff"]}
    assert staff[t.staff_id("ana")] == "Ana"


def test_new_things_keep_the_ids_the_mock_gave_them() -> None:
    # Client tests may pin these; a change here breaks them.
    assert t.staff_id("marisol") == "ae8d23a3-db90-5540-bae0-875918aa81f5"
    assert t.pos_id("device:caja") == "d926ad3f-bfe9-51ff-ab0e-478554b5c74a"
    assert t.pos_id("table:4") == "986c37e2-8ed1-5737-a1f0-8c36891d9b90"
    assert t.pos_id("mod:tortilla") == "e8cf3610-a738-5b1b-a39b-23755f3d20a6"
    assert t.pos_id("order:open") == "530cb29e-d30e-55b5-a543-2fb2fd72e607"


def test_a_dish_with_a_required_modifier() -> None:
    required = [g for g in t.MODIFIER_GROUPS if g.min_select >= 1]
    assert required and all(g.items for g in required)
    assert "P001" in t.GROUP_BY_KEY["tortilla"].items


def test_modifier_options_point_at_real_things() -> None:
    for g in t.MODIFIER_GROUPS:
        assert all(code in t.MENU and t.MENU[code].kind != "modifier" for code in g.items)
        for o in g.options:
            assert all(e.ingredient in t.INGREDIENTS for e in o.effects)


def test_the_extras_cost_what_they_cost_as_items() -> None:
    extras = {o.key: o.price_delta for o in t.GROUP_BY_KEY["extras"].options}
    assert extras == {"queso": t.MENU["P070"].price, "aguacate": t.MENU["P071"].price}


def test_a_sub_recipe() -> None:
    assert r.SALSA_VERDE in t.STOCK
    assert any(k == r.SALSA_VERDE for m in t.POS_MENU for k, _ in m.recipe)
    assert t.PRODUCED_QTY < r.SALSA_VERDE_YIELD * t.PRODUCTION_BATCHES


def test_stock_below_minimum_and_below_zero() -> None:
    assert t.STOCK["aguacate"].on_hand < t.STOCK["aguacate"].min_qty
    assert t.STOCK["pina"].on_hand < 0
    assert all(s.min_qty <= s.max_qty for s in t.STOCK.values())
    assert all(key in t.INGREDIENTS or key == r.SALSA_VERDE for key in t.STOCK)
    assert set(t.COUNTED) <= set(t.STOCK)


def test_a_split_that_does_not_divide_evenly() -> None:
    order = t.CLOSED_ORDER
    gross = sum(
        (
            line.qty
            * (
                t.menu_price(line.code)
                + sum(t.option_of(m.group, m.option).price_delta for m in line.mods)
            )
        ).quantize(Decimal(1))
        for line in order.lines
    )
    assert order.discount_pct is not None
    total = gross - (gross * order.discount_pct / 100).quantize(Decimal(1))
    assert total % order.checks != 0  # three equal checks cannot be equal to the centavo


def test_orders_use_the_menu_the_floor_and_the_staff() -> None:
    labels = {table.label for a in t.AREAS for table in a.tables}
    for order in t.ORDERS:
        assert order.table in labels
        for line in order.lines:
            assert line.code in t.MENU and t.MENU[line.code].kind != "modifier"
            # every required group is answered
            asked = {m.group for m in line.mods}
            for g in t.groups_of(line.code):
                if t.GROUP_BY_KEY[g].min_select:
                    assert g in asked, (order.folio, line.key, g)
            if line.void:
                assert {line.void.by, line.void.authorized_by} <= set(t.STAFF_BY_KEY)


def test_purchases_and_expenses_point_at_real_things() -> None:
    suppliers = {s.key for s in r.SUPPLIERS}
    assert set(t.DELIVERY_DAYS) == suppliers
    for purchase in t.PURCHASES:
        assert purchase.supplier in suppliers
        for line in purchase.lines:
            assert line.ingredient is None or line.ingredient in t.INGREDIENTS
    categories = {k.key for k in t.EXPENSE_CATEGORIES}
    moves = {m.key for m in t.CASH_MOVEMENTS}
    for e in t.EXPENSES:
        assert e.category in categories and e.by in t.STAFF_BY_KEY
        assert e.cash_movement is None or e.cash_movement in moves


def test_every_sold_line_takes_its_recipe_out_of_stock() -> None:
    sold = {m.line for m in t.movements() if m.source == "order:closed"}
    lines = {f"line:{x.key}" for x in t.CLOSED_ORDER.lines if not x.void and t.MENU[x.code].recipe}
    assert sold == lines
