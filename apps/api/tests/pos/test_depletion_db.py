"""TM-182: a sale discounts the inventory by recipe, in the background (`mermia_api.depletion`,
`app.deplete_sales`), against the database. The sale path is not touched: orders are pushed with
the real `apply_push` and the job runs after.

A taco of 2 with a recipe (100 g of A and 2 g of a preparation that takes 50 g of B per 10 g) and an
option that adds 30 g of A takes 260 g of A and 20 g of B, none of the preparation (TM-184); a
second run, or the same push again, adds nothing; a void before preparation gives it back; after
it, the sale becomes waste and on-hand stays put; a line with no recipe writes nothing and stops no
one. A partial void (#1312) wastes only the units it took.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig, at, open_price

from mermia_api import depletion
from tamal_contracts import pos as p

pytestmark = pytest.mark.db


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
    since: datetime  # the database's clock when the test began: the seed's lines are older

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

    def run(self, since: datetime | None = None) -> dict[str, object]:
        out = depletion.run_job(self.rig.db_url, tenant=self.rig.tenant, since=since or self.since)
        assert out is not None
        return out

    def admin(self, sql: str, *args: object) -> None:
        with psycopg.connect(self.rig.db_url, autocommit=True) as a:
            a.execute(sql, args)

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
        # it has a recipe, but only from the year 3000: none of record on the day of the sale
        later = recipe(bare[0], None, None)
        a.execute("update public.recipe set effective_from = '2999-01-01' where id = %s", (later,))
        began = a.execute("select now()").fetchone()
        assert began
        k = Kitchen(
            rig, ia, ib, prep, opt[0], grp[0], bare[0], rig.device(), rig.person("waiter"), began[0]
        )
        try:
            yield k
        finally:
            ings = [ia, ib, prep]
            rids = [sub, dish, later]
            a.execute("set session_replication_role = replica")
            lines = "select id from public.pos_order_line where device_id = %s"
            wasted = (  # a void's entry names its line, a remake's has the event's id
                f"select id from public.waste_entry where order_line_id in ({lines}) or id in"
                " (select id from public.pos_order_event where kind = 'line_remade'"
                " and device_id = any(%s))"
            )
            ids = (k.tablet, rig.devices)
            a.execute(
                f"delete from public.waste_entry_cost where waste_entry_id in ({wasted})", ids
            )
            a.execute(f"delete from public.waste_entry where id in ({wasted})", ids)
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
    assert kitchen.on_hand(kitchen.b) == Decimal("-20")  # 2 x 2 of the preparation x 50 / 10
    assert kitchen.on_hand(kitchen.prep) == 0  # a preparation has no stock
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
    assert kitchen.on_hand(kitchen.a) == 0 and kitchen.on_hand(kitchen.b) == 0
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
        ([kitchen.a, kitchen.b],),
    ).fetchall()
    kitchen.rig.conn.rollback()
    assert [(w[0], w[1], w[2]) for w in waste] == [("void", Decimal("2"), kitchen.rig.item)]
    assert waste[0][3] == 520
    assert sorted((m[2] == kitchen.a, m[3]) for m in moved) == [
        (False, Decimal("-20")), (True, Decimal("-260"))]  # fmt: skip
    assert kitchen.on_hand(kitchen.a) == Decimal("-260")  # taken once, not twice
    assert kitchen.on_hand(kitchen.b) == Decimal("-20")
    assert kitchen.run()["wasted"] == 0


def test_a_table_merge_takes_the_dish_once_even_if_its_void_says_prepared(
    kitchen: Kitchen,
) -> None:
    """#612: A is merged into B, its taco voided and copied onto B. The tablet marks the merge's
    void as prepared; the server stores it as not prepared, so A gives the taco back and B's copy
    takes it: once, with no waste."""
    a = kitchen.sold()
    kitchen.run()  # A's taco is taken
    taco = a.lines[0]
    rig, merge = kitchen.rig, at(10)
    gone = taco.model_copy(
        update={"void": p.LineVoid(at=merge, by=kitchen.waiter, reason_code="union_de_mesas",
                                   was_prepared=True)}
    )  # fmt: skip

    def event(kind: p.OrderEventKind) -> p.OrderEvent:
        return p.OrderEvent(
            id=uuid4(), kind=kind, at=merge, by=kitchen.waiter, device_id=kitchen.tablet
        )

    check = uuid4()
    copy = taco.model_copy(update={"id": uuid4(), "check_id": check, "created_at": merge})
    b = rig.order(kitchen.tablet, kitchen.waiter, [copy], check=check, t=10,
                  events=[event(p.OrderEventKind.merged_in)])  # fmt: skip
    a_merged = rig.order(
        kitchen.tablet, kitchen.waiter, [gone], check=a.checks[0].id, t=10, id=a.id,
        folio=a.folio, merged_into_order_id=b.id, events=[event(p.OrderEventKind.merged_out)],
    )  # fmt: skip
    rig.push(kitchen.tablet, orders=[b, a_merged])

    out_run = kitchen.run()
    assert out_run["sold"] == 1 and out_run["returned"] == 1 and out_run["wasted"] == 0
    assert kitchen.on_hand(kitchen.a) == Decimal("-260")  # one taco of 2, not two
    assert kitchen.on_hand(kitchen.b) == Decimal("-20")
    assert sorted(m[0] for m in kitchen.moves(taco.id)) == [
        "sale", "sale", "sale_return", "sale_return"]  # fmt: skip
    assert [m[0] for m in kitchen.moves(copy.id)] == ["sale", "sale"]
    wasted = rig.count("select count(*) from public.waste_entry where order_line_id = %s", taco.id)
    assert wasted == 0


def test_a_line_with_no_recipe_writes_nothing_and_stops_no_one(kitchen: Kitchen) -> None:
    bare = kitchen.sold(item=kitchen.bare)
    good = kitchen.sold()
    out = kitchen.run()
    assert out["sold"] == 1 and out["no_recipe"] == 1
    assert out["no_recipe_ids"] == [str(bare.lines[0].id)]
    assert kitchen.moves(bare.lines[0].id) == []
    assert len(kitchen.moves(good.lines[0].id)) == 2


def test_a_bought_ingredient_is_taken_gross_by_its_yield(kitchen: Kitchen) -> None:
    kitchen.admin("update public.ingredient set default_yield_pct = 80 where id = %s", kitchen.a)
    order = kitchen.sold(qty="1")
    assert kitchen.run()["sold"] == 1
    # 100 net / 0.80 = 125 gross, plus the option's 30 as stated; the preparation: 2 x 50 / 10 of B
    assert kitchen.on_hand(kitchen.a) == Decimal("-155")
    assert kitchen.on_hand(kitchen.b) == Decimal("-10")
    assert len(kitchen.moves(order.lines[0].id)) == 2


def test_a_recipe_with_no_yield_skips_that_line_and_invents_nothing(kitchen: Kitchen) -> None:
    kitchen.admin(
        "update public.recipe_line set yield_override_pct = 0 where ingredient_id = %s", kitchen.a
    )
    order = kitchen.sold()
    out = kitchen.run()
    assert out["sold"] == 0 and out["failed_ids"] == [str(order.lines[0].id)]
    assert kitchen.moves(order.lines[0].id) == []


def test_lines_that_always_fail_are_set_aside_and_do_not_hold_the_batch(
    kitchen: Kitchen, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#609: three lines of a recipe with a yield of 0 fail every run. With a batch of 2 they
    held back a good line sent after them for good; now each failure is parked with its reason."""
    monkeypatch.setattr(depletion, "BATCH", 2)
    kitchen.admin(
        "update public.recipe_line set yield_override_pct = 0 where ingredient_id = %s", kitchen.a
    )
    kitchen.admin(
        "update public.recipe set effective_from = '2000-01-01' where menu_item_id = %s",
        kitchen.bare,
    )
    kitchen.admin(
        "insert into public.recipe_line (tenant_id, recipe_id, ingredient_id, qty_base)"
        " select tenant_id, id, %s, 10 from public.recipe where menu_item_id = %s",
        kitchen.b,
        kitchen.bare,
    )
    bad = [kitchen.sold().lines[0].id for _ in range(3)]
    good = kitchen.sold(item=kitchen.bare).lines[0].id
    kitchen.admin(
        "update public.pos_order_line set sent_at = sent_at - interval '1 hour' where id = any(%s)",
        bad,
    )  # the failing lines come first in line
    first = kitchen.run()
    assert first["sold"] == 0 and len(first["failed_ids"]) == 2  # type: ignore[arg-type]
    second = kitchen.run()
    assert second["sold"] == 1 and len(second["failed_ids"]) == 1  # type: ignore[arg-type]
    assert len(kitchen.moves(good)) == 2  # the recipe's B and the option's A
    parked = kitchen.rig.conn.execute(
        "select line_id, reason, attempts from public.sale_depletion_failure"
        " where line_id = any(%s) order by line_id",
        (bad,),
    ).fetchall()
    kitchen.rig.conn.rollback()
    assert sorted(r[0] for r in parked) == sorted(bad)
    assert all("no yield" in r[1] and r[2] == 1 for r in parked)
    third = kitchen.run()  # all three parked: nothing is tried, nothing is lost
    assert third["sold"] == 0 and third["failed_ids"] == [] and third["parked"] == 3


def test_a_parked_line_is_tried_again_later_and_forgotten_once_it_works(
    kitchen: Kitchen,
) -> None:
    kitchen.admin(
        "update public.recipe_line set yield_override_pct = 0 where ingredient_id = %s", kitchen.a
    )
    line = kitchen.sold().lines[0].id
    assert kitchen.run()["failed_ids"] == [str(line)]
    kitchen.admin("update public.recipe_line set yield_override_pct = null")
    assert kitchen.run()["sold"] == 0  # parked: not tried yet, an hour has not passed
    kitchen.admin(
        "update public.sale_depletion_failure set failed_at = now() - interval '2 hours'"
        " where line_id = %s",
        line,
    )
    assert kitchen.run()["sold"] == 1
    left = kitchen.rig.count(
        "select count(*) from public.sale_depletion_failure where line_id = %s", line
    )
    assert left == 0 and len(kitchen.moves(line)) == 2


def test_a_waste_entry_is_reversed_when_the_void_turns_out_not_prepared(
    kitchen: Kitchen,
) -> None:
    """#615: the stored void was prepared (waste) and the server later keeps an earlier, not
    prepared one: the dish was never made, so the waste is undone and on-hand is back to zero."""
    order = kitchen.sold()
    line = order.lines[0].id
    kitchen.run()
    kitchen.void(order, prepared=True)
    assert kitchen.run()["wasted"] == 1
    assert kitchen.on_hand(kitchen.a) == Decimal("-260")
    kitchen.admin("update public.pos_order_line set void_was_prepared = false where id = %s", line)
    out = kitchen.run()
    assert out["unwasted"] == 1 and out["wasted"] == 0
    assert kitchen.on_hand(kitchen.a) == 0 and kitchen.on_hand(kitchen.b) == 0
    entries = kitchen.rig.count(
        "select count(*) from public.waste_entry where order_line_id = %s", line
    )
    waste_value = kitchen.rig.count(
        "select coalesce(sum(value), 0) from public.stock_movement"
        " where kind = 'waste' and ingredient_id = any(%s)",
        [kitchen.a, kitchen.b],
    )
    assert entries == 0 and waste_value == 0  # the income statement's waste_value is back to 0
    assert kitchen.run()["unwasted"] == 0  # once
    # and if the earliest void is prepared again, the dish is waste again, once
    kitchen.admin("update public.pos_order_line set void_was_prepared = true where id = %s", line)
    assert kitchen.run()["wasted"] == 1
    assert kitchen.on_hand(kitchen.a) == Decimal("-260")
    assert kitchen.run()["wasted"] == 0
    # flipping again undoes the second entry too: no waste is left in the ledger without an entry
    kitchen.admin("update public.pos_order_line set void_was_prepared = false where id = %s", line)
    assert kitchen.run()["unwasted"] == 1
    assert kitchen.on_hand(kitchen.a) == 0 and kitchen.on_hand(kitchen.b) == 0
    assert (
        kitchen.rig.count("select count(*) from public.waste_entry where order_line_id = %s", line)
        == 0
    )


def test_unwaste_only_touches_the_callers_own_tenant(kitchen: Kitchen) -> None:
    """TM-615 review: the undo is given the tenant and finds the entry only inside it, so a foreign
    tenant id (or a foreign line id) changes nothing: no entry deleted, no movement written."""
    order = kitchen.sold()
    line = order.lines[0].id
    kitchen.run()
    kitchen.void(order, prepared=True)
    assert kitchen.run()["wasted"] == 1
    moves = "select count(*) from public.stock_movement where ingredient_id = any(%s)"
    ings = [kitchen.a, kitchen.b, kitchen.prep]
    before = kitchen.rig.count(moves, ings)
    entry = "select count(*) from public.waste_entry where order_line_id = %s"
    with psycopg.connect(kitchen.rig.db_url, autocommit=True) as a:
        got = a.execute("select app.unwaste_sale_line(%s, %s)", (uuid4(), line)).fetchone()
    assert got is not None and got[0] is None
    assert kitchen.rig.count(entry, line) == 1 and kitchen.rig.count(moves, ings) == before
    # the right tenant does undo it
    with psycopg.connect(kitchen.rig.db_url, autocommit=True) as a:
        got = a.execute(
            "select app.unwaste_sale_line(%s, %s)", (kitchen.rig.tenant, line)
        ).fetchone()
    assert got is not None and got[0] == "unwasted"
    assert kitchen.rig.count(entry, line) == 0


def test_a_positive_waste_row_must_name_the_movement_it_undoes(kitchen: Kitchen) -> None:
    """TM-615 review: a positive 'waste' with no source_line_id is refused."""
    base = (
        "insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta,"
        " occurred_at, business_date, source_type, source_id, source_line_id)"
        " values (%s, %s, %s, 'waste', %s, now(), current_date, 'waste', %s, %s)"
    )
    for own in (False, True):
        sid = uuid4()
        args = (kitchen.rig.tenant, kitchen.rig.here, kitchen.a, "5", sid, sid if own else None)
        with (
            psycopg.connect(kitchen.rig.db_url, autocommit=True) as a,
            pytest.raises(psycopg.errors.CheckViolation),
        ):
            a.execute(base, args)


def test_the_window_is_the_servers_clock_not_the_devices(kitchen: Kitchen) -> None:
    """The line says it was sent on 3 December (a tablet offline for days) but arrived just now."""
    kitchen.sold()
    soon = kitchen.since + timedelta(hours=1)
    assert kitchen.run(since=soon)["sold"] == 0  # not stored since then
    assert kitchen.run()["sold"] == 1  # stored since the test began: its old `sent_at` is no matter


def test_a_second_worker_gets_none_and_a_busy_tenant_waits(kitchen: Kitchen) -> None:
    kitchen.sold()
    with psycopg.connect(kitchen.rig.db_url) as other:
        other.execute("select pg_advisory_xact_lock(hashtextextended('tamal:sales_depletion', 0))")
        assert depletion.run_job(kitchen.rig.db_url, since=kitchen.since) is None
    with psycopg.connect(kitchen.rig.db_url) as holder:  # an adjustment holds the tenant's lock
        holder.execute(
            "select pg_advisory_xact_lock(hashtextextended('inventory:' || %s::text, 0))",
            (kitchen.rig.tenant,),
        )
        out = kitchen.run()
        assert out["busy_tenants"] == 1 and out["sold"] == 0
    assert kitchen.run()["sold"] == 1  # the next run takes it


@pytest.mark.parametrize(("void", "cost", "waste"), [(None, 520, 0), (False, 0, 0), (True, 0, 520)])
def test_the_income_statement_counts_a_dish_once(
    kitchen: Kitchen, void: bool | None, cost: int, waste: int
) -> None:
    """TM-1356: waste comes off the profit, so no dish may be in both cost_of_goods and waste_value:
    a sold dish is cost, a void before preparation is neither, a void after it is waste only."""
    rig = kitchen.rig

    def statement(day: object) -> tuple[int, int]:
        with psycopg.connect(rig.db_url) as a:  # the function is the owner's, no client's
            row = a.execute(
                "select cost_of_goods, waste_value from app.income_statement_days(%s, %s, %s, %s)",
                (rig.tenant, [rig.here], day, day),
            ).fetchone()
        assert row
        return int(row[0]), int(row[1])

    day = kitchen.sold(sent=False).business_date
    cost_before, waste_before = statement(day)
    order = kitchen.sold()
    kitchen.run()
    if void is not None:
        kitchen.void(order, prepared=void)
        kitchen.run()
    # the order's cost counts once it is a fact: closed, with its paid ticket
    kitchen.admin(
        "update public.pos_order set status = 'closed', closed_at = opened_at where id = %s",
        order.id,
    )
    kitchen.admin(
        "insert into public.sale_ticket (tenant_id, location_id, source_id, external_id, batch_id,"
        " business_date, subtotal, discount, tax, tip, total, status)"
        " select %s, %s, x.source_id, %s, x.batch_id, %s, 0, 0, 0, 0, 0, 'paid'"
        " from app.pos_sales_batch(%s, %s, %s) x",
        rig.tenant, rig.here, str(order.id), day, rig.tenant, rig.here, day,
    )  # fmt: skip
    after = statement(day)
    assert (after[0] - cost_before, after[1] - waste_before) == (cost, waste)


def _void_some(
    k: Kitchen,
    order: p.Order,
    line: p.OrderLine,
    keep: str | None,
    *,
    prepared: bool = True,
    t: float = 8,
    differs: dict[str, object] | None = None,
) -> p.OrderLine | None:
    """What the tablet's `voidLine` writes: the whole line voided and, when `keep`, a line of the
    units that stay, made at the void's instant by the one who voided (#1309)."""
    void = p.LineVoid(at=at(t), by=k.waiter, reason_code="equivocado", was_prepared=prepared)
    lines = [line.model_copy(update={"void": void})]
    rest = None
    if keep is not None:
        made = {"id": uuid4(), "qty": Decimal(keep), "created_at": at(t), "created_by": k.waiter}
        rest = line.model_copy(update={**made, **(differs or {})})
        lines.append(rest)
    again = k.rig.order(
        k.tablet, k.waiter, lines, check=line.check_id, t=t, id=order.id, folio=order.folio
    )
    k.rig.push(k.tablet, orders=[again])
    return rest


def _assert_books(k: Kitchen, *, cooked: str, wasted: str, entries: list[str]) -> None:
    """A dish takes 130 g of A (2.60 pesos) and 10 g of B (no cost). Stock fell by
    what was cooked, and cost of goods + waste is exactly that."""

    def total(column: str, ing: UUID, kinds: list[str]) -> Decimal:
        return Decimal(
            k.rig.count(
                f"select coalesce(-sum({column}), 0) from public.stock_movement"
                " where ingredient_id = %s and kind::text = any(%s)",
                ing,
                kinds,
            )
        )

    made, lost = Decimal(cooked), Decimal(wasted)
    sales = ["sale", "sale_return"]
    for ing, per_unit in ((k.a, 130), (k.b, 10)):
        assert k.on_hand(ing) == -per_unit * made
        assert total("qty_delta", ing, sales) == per_unit * (made - lost)
        assert total("qty_delta", ing, ["waste"]) == per_unit * lost
    assert total("value", k.a, sales) == 260 * (made - lost)
    assert total("value", k.a, ["waste"]) == 260 * lost
    rows = k.rig.conn.execute(
        "select w.qty, c.value from public.waste_entry w"
        " left join public.waste_entry_cost c on c.waste_entry_id = w.id"
        " join public.pos_order_line l on l.id = w.order_line_id"
        " where l.device_id = %s order by w.qty",
        (k.tablet,),
    ).fetchall()
    k.rig.conn.rollback()
    assert [tuple(r) for r in rows] == [(Decimal(q), 260 * Decimal(q)) for q in entries]


def _assert_settled(k: Kitchen) -> None:
    out = k.run()
    assert (out["sold"], out["returned"], out["wasted"], out["unwasted"]) == (0, 0, 0, 0)
    assert out["failed_ids"] == []


@pytest.mark.parametrize("seen", ["all_at_once", "rest_depleted_first", "void_processed_first"])
@pytest.mark.parametrize(
    ("ordered", "keeps", "wasted", "entries"),
    [
        ("2", ["1"], "1", ["1"]),
        ("3", ["1"], "2", ["2"]),
        ("3", ["2", "1"], "2", ["1", "1"]),  # the rest of a partial void, voided in part again
        ("2", [None], "2", ["2"]),  # a full void
    ],
)
def test_a_prepared_partial_void_wastes_only_the_units_voided(
    kitchen: Kitchen,
    seen: str,
    ordered: str,
    keeps: list[str | None],
    wasted: str,
    entries: list[str],
) -> None:
    order = kitchen.sold(qty=ordered)
    line: p.OrderLine | None = order.lines[0]
    for n, keep in enumerate(keeps):
        assert line is not None
        if seen != "all_at_once":
            kitchen.run()  # the line is depleted before its void arrives
        rest = _void_some(kitchen, order, line, keep, t=8 + n)
        if seen == "rest_depleted_first":
            kitchen.run()  # one run depletes the rest, then handles the void
        elif seen == "void_processed_first":
            kitchen.admin("select app.void_sale_line(%s)", line.id)  # the rest: not depleted yet
        line = rest
    kitchen.run()
    _assert_books(kitchen, cooked=ordered, wasted=wasted, entries=entries)
    _assert_settled(kitchen)
    _assert_books(kitchen, cooked=ordered, wasted=wasted, entries=entries)


@pytest.mark.parametrize("depleted_first", [False, True])
def test_a_partial_void_not_prepared_leaves_only_the_units_that_stayed(
    kitchen: Kitchen, depleted_first: bool
) -> None:
    order = kitchen.sold()
    if depleted_first:
        kitchen.run()
    _void_some(kitchen, order, order.lines[0], "1", prepared=False)
    kitchen.run()
    _assert_books(kitchen, cooked="1", wasted="0", entries=[])
    _assert_settled(kitchen)


def test_a_partial_voids_waste_is_undone_exactly(kitchen: Kitchen) -> None:
    order = kitchen.sold()
    line = order.lines[0]
    kitchen.run()
    _void_some(kitchen, order, line, "1")
    kitchen.run()
    flip = "update public.pos_order_line set void_was_prepared = %s where id = %s"
    kitchen.admin(flip, False, line.id)
    assert kitchen.run()["unwasted"] == 1
    _assert_books(kitchen, cooked="1", wasted="0", entries=[])
    _assert_settled(kitchen)
    kitchen.admin(flip, True, line.id)
    assert kitchen.run()["wasted"] == 1
    _assert_books(kitchen, cooked="2", wasted="1", entries=["1"])


def test_a_weight_line_is_wasted_whole(kitchen: Kitchen) -> None:
    """As `voided_qty`: nothing is subtracted from a quantity that is not whole units."""
    order = kitchen.sold(qty="1.500")
    kitchen.run()
    _void_some(kitchen, order, order.lines[0], "1.500")
    kitchen.run()
    _assert_books(kitchen, cooked="3", wasted="1.5", entries=["1.5"])
    _assert_settled(kitchen)


def test_a_rest_as_big_as_the_line_means_the_void_took_nothing(kitchen: Kitchen) -> None:
    """`voided_qty` says 0 (no tablet writes it): nothing is waste, and it settles."""
    order = kitchen.sold()
    kitchen.run()
    _void_some(kitchen, order, order.lines[0], "2")
    out = kitchen.run()
    assert out["returned"] == 1 and out["wasted"] == 0 and out["failed_ids"] == []
    _assert_books(kitchen, cooked="2", wasted="0", entries=[])
    _assert_settled(kitchen)


@pytest.mark.parametrize("differs", ["created_at", "created_by", "sent_at", "round_id"])
def test_a_line_that_is_not_the_rest_of_the_void_takes_nothing_from_it(
    kitchen: Kitchen, differs: str
) -> None:
    other = {"created_at": at(7), "created_by": kitchen.rig.person("waiter"),
             "sent_at": at(2), "round_id": uuid4()}  # fmt: skip
    order = kitchen.sold()
    kitchen.run()
    _void_some(kitchen, order, order.lines[0], "1", differs={differs: other[differs]})
    kitchen.run()
    _assert_books(kitchen, cooked="3", wasted="2", entries=["2"])


def test_a_wrong_price_taken_back_leaves_the_sales_and_the_waste(kitchen: Kitchen) -> None:
    """TM-1472: what was sold, given back and wasted at a mistyped cost takes the right one."""

    def money() -> list[tuple[str, Decimal, int]]:
        rows = kitchen.rig.conn.execute(
            "select kind::text, unit_cost, value from public.stock_movement"
            " where ingredient_id = %s order by kind::text, value",
            (kitchen.a,),
        ).fetchall()
        kitchen.rig.conn.rollback()
        return [(r[0], r[1], r[2]) for r in rows]

    kitchen.sold()
    kitchen.run()  # sold before the mistake, at $0.02
    kitchen.admin(
        "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
        " effective_from, source, source_ref) values (%s, %s, 20, '2026-01-02', 'manual', 'wrong')",
        kitchen.rig.tenant, kitchen.a,
    )  # fmt: skip
    kitchen.sold()
    gone, later = kitchen.sold(), kitchen.sold()
    kitchen.run()
    kitchen.void(gone, prepared=True)
    kitchen.run()
    assert (Decimal(20), -520_000) in [m[1:] for m in money()]
    before = kitchen.on_hand(kitchen.a)
    kitchen.admin("delete from public.ingredient_price where source_ref = 'wrong'")
    right = Decimal("0.02")
    assert money() == [("sale", right, -520)] * 4 + [("sale_return", right, 520),
                                                     ("waste", right, -520)]  # fmt: skip
    assert kitchen.on_hand(kitchen.a) == before
    assert (
        kitchen.rig.count(
            "select c.value from public.waste_entry_cost c join public.waste_entry w"
            " on w.id = c.waste_entry_id where w.order_line_id = %s",
            gone.lines[0].id,
        )
        == 520
    )
    kitchen.void(later, prepared=False)  # a void after the correction gives back the right cost
    kitchen.run()
    assert money().count(("sale_return", right, 520)) == 2
