"""TM-182: a sale discounts the inventory by recipe, in the background (`mermia_api.depletion`,
`app.deplete_sales`), against the database. The sale path is not touched: orders are pushed with
the real `apply_push` and the job runs after.

A taco of 2 with a recipe (100 g of A and 2 portions of a sub-recipe) and an option that adds 30 g
of A takes 260 g of A and 4 of the prepared one; a second run, or the same push again, adds
nothing; a void before preparation gives it back; after it, the sale becomes waste and on-hand
stays put; a line with no recipe writes nothing and stops no one.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig, at, open_price

from mermia_api import depletion
from tamal_contracts import pos as p

pytestmark = pytest.mark.db
SINCE = at(-24 * 60)  # keeps the seed's own lines (days earlier) out of the run


@dataclass
class Kitchen:
    rig: Rig
    a: UUID
    b: UUID
    prep: UUID
    option: UUID
    group: UUID
    bare: UUID  # a menu item with no recipe
    tablet: UUID
    waiter: UUID

    def on_hand(self, ing: UUID) -> Decimal:
        return Decimal(
            self.rig.count(
                "select coalesce(sum(qty_delta), 0) from public.stock_movement"
                " where ingredient_id = %s",
                ing,
            )
        )

    def moves(self, line: UUID) -> list[tuple[str, str, Decimal]]:
        rows = self.rig.conn.execute(
            "select kind::text, i.name, m.qty_delta from public.stock_movement m"
            " join public.ingredient i on i.id = m.ingredient_id"
            " where m.source_line_id = %s order by 1, 2",
            (line,),
        ).fetchall()
        self.rig.conn.rollback()
        return [(r[0], r[1], r[2]) for r in rows]

    def run(self) -> dict[str, object]:
        out = depletion.run_job(self.rig.db_url, tenant=self.rig.tenant, since=SINCE)
        assert out is not None
        return out

    def sold(self, *, qty: str = "2", sent: bool = True, item: UUID | None = None) -> p.Order:
        check = uuid4()
        line = self.rig.line(self.tablet, check, self.waiter, qty=qty)
        mods = [p.LineModifier(group_id=self.group, option_id=self.option, name="Extra")]
        line = line.model_copy(
            update={
                "modifiers": mods,
                "sent_at": at(1) if sent else None,
                "menu_item_id": item or line.menu_item_id,
            }
        )
        order = self.rig.order(self.tablet, self.waiter, [line], check=check)
        self.rig.push(self.tablet, orders=[order])
        return order

    def void(self, order: p.Order, *, prepared: bool) -> None:
        line = order.lines[0].model_copy(
            update={
                "void": p.LineVoid(
                    at=at(8), by=self.waiter, reason_code="equivocado", was_prepared=prepared
                )
            }
        )
        again = self.rig.order(
            self.tablet,
            self.waiter,
            [line],
            check=order.checks[0].id,
            t=9,
            id=order.id,
            folio=order.folio,
        )
        self.rig.push(self.tablet, orders=[again])


@pytest.fixture
def kitchen(rig: Rig) -> Iterator[Kitchen]:
    tenant = rig.tenant
    with psycopg.connect(rig.db_url, autocommit=True) as a:

        def ingredient(name: str, prepared: bool = False) -> UUID:
            row = a.execute(
                "insert into public.ingredient (tenant_id, name, base_unit, is_prepared)"
                " values (%s, %s, 'g', %s) returning id",
                (tenant, f"zz182 {name} {uuid4().hex[:6]}", prepared),
            ).fetchone()
            assert row
            return UUID(str(row[0]))

        ia, ib, prep = ingredient("a"), ingredient("b"), ingredient("prep", True)
        a.execute(
            "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
            " effective_from, source) values (%s, %s, 0.02, '2026-01-01', 'manual')",
            (tenant, ia),
        )

        def recipe(item: UUID | None, produces: UUID | None, yield_qty: int | None) -> UUID:
            row = a.execute(
                "insert into public.recipe (tenant_id, menu_item_id, produces_ingredient_id,"
                " recipe_version, yield_qty, status) values (%s, %s, %s, 9999, %s, 'confirmed')"
                " returning id",
                (tenant, item, produces, yield_qty),
            ).fetchone()
            assert row
            return UUID(str(row[0]))

        sub = recipe(None, prep, 10)
        dish = recipe(rig.item, None, None)
        for rid, ing, sub_id, qty in ((sub, ib, None, 50), (dish, ia, None, 100),
                                      (dish, None, sub, 2)):  # fmt: skip
            a.execute(
                "insert into public.recipe_line (tenant_id, recipe_id, ingredient_id,"
                " sub_recipe_id, qty_base) values (%s, %s, %s, %s, %s)",
                (tenant, rid, ing, sub_id, qty),
            )
        grp = a.execute(
            "insert into public.modifier_group (tenant_id, name) values (%s, 'zz182') returning id",
            (tenant,),
        ).fetchone()
        assert grp
        opt = a.execute(
            "insert into public.modifier_option (tenant_id, group_id, name)"
            " values (%s, %s, 'Extra') returning id",
            (tenant, grp[0]),
        ).fetchone()
        assert opt
        a.execute(
            "insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id,"
            " qty_delta) values (%s, %s, %s, 30)",
            (tenant, opt[0], ia),
        )
        a.execute(
            "insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id)"
            " values (%s, %s, %s)",
            (tenant, rig.item, grp[0]),
        )
        bare = a.execute(
            "select id from public.menu_item m where tenant_id = %s and is_active"
            " and kind <> 'modifier' and (location_id is null or location_id = %s)"
            " and id <> %s and not exists"
            " (select 1 from public.recipe r where r.menu_item_id = m.id)"
            " order by id limit 1",
            (tenant, rig.here, rig.item),
        ).fetchone()
        assert bare, "the seed has an item with no recipe"
        open_price(rig.db_url, bare[0], True)
        k = Kitchen(rig, ia, ib, prep, opt[0], grp[0], bare[0], rig.device(), rig.person("waiter"))
        try:
            yield k
        finally:
            ings = [ia, ib, prep]
            rids = [sub, dish]
            a.execute("set session_replication_role = replica")
            lines = "select id from public.pos_order_line where device_id = %s"
            a.execute(
                "delete from public.waste_entry_cost where waste_entry_id in (select id from"
                f" public.waste_entry where order_line_id in ({lines}))",
                (k.tablet,),
            )
            a.execute(
                f"delete from public.waste_entry where order_line_id in ({lines})", (k.tablet,)
            )
            a.execute("delete from public.stock_movement where ingredient_id = any(%s)", (ings,))
            a.execute("delete from public.stock_level where ingredient_id = any(%s)", (ings,))
            a.execute("delete from public.recipe_line where recipe_id = any(%s)", (rids,))
            a.execute("delete from public.recipe where id = any(%s)", (rids,))
            a.execute("delete from public.menu_item_modifier_group where group_id = %s", (grp[0],))
            a.execute("delete from public.modifier_option_effect where ingredient_id = %s", (ia,))
            a.execute("delete from public.modifier_option where id = %s", (opt[0],))
            a.execute("delete from public.modifier_group where id = %s", (grp[0],))
            a.execute("delete from public.ingredient_price where ingredient_id = %s", (ia,))
            a.execute("delete from public.ingredient where id = any(%s)", (ings,))
            a.execute("set session_replication_role = origin")
            open_price(rig.db_url, bare[0], False)


def test_a_sent_line_takes_its_recipe_and_modifier_once(kitchen: Kitchen) -> None:
    order = kitchen.sold()
    line = order.lines[0].id
    out = kitchen.run()
    assert out["sold"] == 1 and out["failed_ids"] == []
    assert kitchen.on_hand(kitchen.a) == Decimal("-260")  # 2 x (100 + 30)
    assert kitchen.on_hand(kitchen.prep) == Decimal("-4")  # 2 x 2, not exploded to raw
    assert kitchen.on_hand(kitchen.b) == 0
    assert [m[0] for m in kitchen.moves(line)] == ["sale", "sale"]
    row = kitchen.rig.conn.execute(
        "select unit_cost, value, business_date, source_id = %s from public.stock_movement"
        " where source_line_id = %s and ingredient_id = %s",
        (order.id, line, kitchen.a),
    ).fetchone()
    kitchen.rig.conn.rollback()
    assert row == (Decimal("0.02"), -520, order.business_date, True)

    assert kitchen.run()["sold"] == 0  # a second run adds nothing
    kitchen.rig.push(kitchen.tablet, orders=[order])  # nor does the same push again
    assert kitchen.run()["sold"] == 0
    assert kitchen.on_hand(kitchen.a) == Decimal("-260")


def test_a_line_not_sent_yet_takes_nothing(kitchen: Kitchen) -> None:
    kitchen.sold(sent=False)
    assert kitchen.run()["sold"] == 0
    assert kitchen.on_hand(kitchen.a) == 0


def test_a_void_before_preparation_gives_back_exactly(kitchen: Kitchen) -> None:
    order = kitchen.sold()
    kitchen.run()
    kitchen.void(order, prepared=False)
    out = kitchen.run()
    assert out["returned"] == 1 and out["wasted"] == 0
    assert kitchen.on_hand(kitchen.a) == 0 and kitchen.on_hand(kitchen.prep) == 0
    assert sorted(m[0] for m in kitchen.moves(order.lines[0].id)) == [
        "sale", "sale", "sale_return", "sale_return"]  # fmt: skip
    assert kitchen.run()["returned"] == 0  # once


def test_a_void_after_preparation_is_waste_and_on_hand_does_not_fall_twice(
    kitchen: Kitchen,
) -> None:
    order = kitchen.sold()
    kitchen.run()
    kitchen.void(order, prepared=True)
    out = kitchen.run()
    assert out["wasted"] == 1
    line = order.lines[0].id
    waste = kitchen.rig.conn.execute(
        "select w.source, w.qty, w.menu_item_id, c.value from public.waste_entry w"
        " left join public.waste_entry_cost c on c.waste_entry_id = w.id"
        " where w.order_line_id = %s",
        (line,),
    ).fetchall()
    moved = kitchen.rig.conn.execute(
        "select kind::text, source_type, ingredient_id, qty_delta from public.stock_movement"
        " m where kind = 'waste' and ingredient_id = any(%s)",
        ([kitchen.a, kitchen.prep],),
    ).fetchall()
    kitchen.rig.conn.rollback()
    assert [(w[0], w[1], w[2]) for w in waste] == [("void", Decimal("2"), kitchen.rig.item)]
    assert waste[0][3] == 520
    assert sorted((m[2] == kitchen.a, m[3]) for m in moved) == [
        (False, Decimal("-4")), (True, Decimal("-260"))]  # fmt: skip
    assert kitchen.on_hand(kitchen.a) == Decimal("-260")  # taken once, not twice
    assert kitchen.on_hand(kitchen.prep) == Decimal("-4")
    assert kitchen.run()["wasted"] == 0


def test_a_line_with_no_recipe_writes_nothing_and_stops_no_one(kitchen: Kitchen) -> None:
    bare = kitchen.sold(item=kitchen.bare)
    good = kitchen.sold()
    out = kitchen.run()
    assert out["sold"] == 1 and out["no_recipe"] == 1
    assert out["no_recipe_ids"] == [str(bare.lines[0].id)]
    assert kitchen.moves(bare.lines[0].id) == []
    assert len(kitchen.moves(good.lines[0].id)) == 2
