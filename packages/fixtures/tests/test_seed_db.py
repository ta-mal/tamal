"""TM-124: `supabase db reset` loads the restaurant the mock serves.

Reads the seeded database (MERMIA_DB_URL, after `supabase db reset`) and compares it with the
mock's models, which are built from the same fixture. The orders, the shift and its cash
movements went in through the push's own SQL, so the documents the database gives back must be
the ones the mock serves, to the centavo.
"""

import os
from decimal import Decimal
from typing import Any

import psycopg
import pytest

from mermia_fixtures import demo as d
from mermia_fixtures import tamal as t
from tamal_contracts import pos as p

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]


@pytest.fixture
def conn() -> Any:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    with psycopg.connect(url) as c:
        yield c


def _rows(conn: Conn, sql: str, *args: Any) -> list[tuple[Any, ...]]:
    return conn.execute(sql, args).fetchall()


def test_the_pos_snapshot_is_in_the_database(conn: Conn) -> None:
    loc = t.location_id()
    items = _rows(
        conn,
        """select m.id::text, m.name, p.price_gross, s.name
           from menu_item m
           join menu_item_location ml on ml.menu_item_id = m.id and ml.location_id = %s
           join prep_station s on s.id = ml.station_id
           join menu_item_price p on p.menu_item_id = m.id and p.location_id = %s""",
        loc,
        loc,
    )
    station = {s.id: s.name for s in d.STATIONS}
    assert sorted(items) == sorted(
        (str(m.id), m.name, m.price, station[m.station_id]) for m in d.MENU_ITEMS if m.station_id
    )
    tables = _rows(
        conn,
        "select a.name, t.label, t.seats from dining_table t join dining_area a on a.id = t.area_id"
        " where t.location_id = %s",
        loc,
    )
    area = {a.id: a.name for a in d.AREAS}
    assert sorted(tables) == sorted((area[x.area_id], x.label, x.seats) for x in d.TABLES)
    groups = _rows(
        conn,
        """select g.name, g.min_select, g.max_select, count(o.id)
           from modifier_group g join modifier_option o on o.group_id = g.id
           where g.tenant_id = %s group by g.id""",
        t.tenant_id(),
    )
    assert sorted(groups) == sorted(
        (g.name, g.min_select, g.max_select, len(g.options)) for g in d.MODIFIER_GROUPS
    )
    staff = _rows(
        conn,
        """select s.id::text, s.display_name, s.pos_role::text from staff s
           join staff_location sl on sl.staff_id = s.id and sl.location_id = %s""",
        loc,
    )
    assert sorted(staff) == sorted((str(s.id), s.display_name, s.role.value) for s in d.STAFF)


def _document(conn: Conn, kind: str, id_: Any) -> dict[str, Any]:
    function = {"order": "pos_order_document", "shift": "pos_shift_document"}[kind]
    row = conn.execute(f"select app.{function}(%s, %s)", (t.tenant_id(), id_)).fetchone()
    assert row is not None and row[0] is not None, (kind, id_)
    doc: dict[str, Any] = row[0]
    return doc


def test_the_orders_are_the_ones_the_mock_serves(conn: Conn) -> None:
    for order in d.ORDERS:
        stored = p.Order.model_validate(_document(conn, "order", order.id))
        assert stored.totals == order.totals, order.folio
        assert [c.totals for c in stored.checks] == [c.totals for c in order.checks]
        assert {line.id for line in stored.lines} == {line.id for line in order.lines}
        assert {pay.id: pay.amount for pay in stored.payments} == {
            pay.id: pay.amount for pay in order.payments
        }
        assert stored.flags == []  # the server agreed with every total the mock computed
    closed = p.Order.model_validate(_document(conn, "order", d.CLOSED_ORDER.id))
    assert [c.totals.total for c in closed.checks] == [33334, 33333, 33333]


def test_the_shift_and_its_cash(conn: Conn) -> None:
    shift = p.Shift.model_validate(_document(conn, "shift", d.SHIFT))
    assert (shift.status, shift.opening_float) == (d.OPEN_SHIFT.status, t.OPENING_FLOAT)
    moved = _rows(
        conn,
        "select id::text, kind::text, amount from pos_cash_movement where shift_id = %s",
        d.SHIFT,
    )
    assert sorted(moved) == sorted((str(m.id), m.kind.value, m.amount) for m in d.CASH_MOVEMENTS)
    linked = _rows(
        conn, "select amount from expense where cash_movement_id = %s", d.CASH_MOVEMENTS[0].id
    )
    assert linked == [(t.EXPENSES[0].amount,)]


def test_stock_is_what_its_movements_add_up_to(conn: Conn) -> None:
    levels = dict(
        _rows(
            conn,
            "select ingredient_id::text, on_hand from stock_level where location_id = %s",
            t.location_id(),
        )
    )
    assert levels == {t.ingredient_id(k): t.on_hand(k) for k in t.STOCK}
    by_key = {t.ingredient_id(k): k for k in t.STOCK}
    below = {by_key[i] for i, qty in levels.items() if qty < t.STOCK[by_key[i]].min_qty}
    assert {"aguacate", "pina"} <= below and levels[t.ingredient_id("pina")] < 0
    counted = dict(
        _rows(
            conn,
            "select ingredient_id::text, last_counted_at from stock_level where location_id = %s",
            t.location_id(),
        )
    )
    assert counted == {str(s.ingredient_id): s.last_counted_at for s in d.STOCK}


def test_replaying_a_sold_line_adds_nothing(conn: Conn) -> None:
    line = next(x for x in d.CLOSED_ORDER.lines if not x.void)
    moved = _rows(
        conn,
        """select ingredient_id, qty_delta from stock_movement
           where source_type = 'order_line' and source_id = %s and source_line_id = %s""",
        d.CLOSED_ORDER.id,
        line.id,
    )
    assert moved
    with conn.transaction(force_rollback=True), pytest.raises(psycopg.errors.UniqueViolation):
        ingredient, qty = moved[0]
        conn.execute(
            """insert into stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta,
                 occurred_at, business_date, source_type, source_id, source_line_id)
               values (%s, %s, %s, 'sale', %s, now(), current_date, 'order_line', %s, %s)""",
            (t.tenant_id(), t.location_id(), ingredient, qty, d.CLOSED_ORDER.id, line.id),
        )


def test_the_count_the_waste_and_the_sub_recipe(conn: Conn) -> None:
    lines = _rows(
        conn,
        """select l.ingredient_id::text, l.counted_qty, e.expected_qty from stock_count_line l
           join stock_count_expected e on e.count_line_id = l.id where l.count_id = %s""",
        d.COUNT_ID,
    )
    assert sorted(lines) == sorted(
        (str(x.ingredient_id), x.counted_qty, x.expected_qty) for x in d.variance().lines
    )
    # TM-562: what waste and production cost is in their own costing.read tables
    waste = _rows(
        conn,
        """select w.source, c.value from waste_entry w
           left join waste_entry_cost c on c.waste_entry_id = w.id where w.location_id = %s""",
        t.location_id(),
    )
    assert sorted(waste) == sorted((w.source.value, w.value) for w in d.WASTE)
    batch = _rows(
        conn,
        """select r.produces_ingredient_id::text, b.produced_qty, b.expected_qty, c.unit_cost
           from production_batch b join recipe r on r.id = b.recipe_id
           left join production_batch_cost c on c.production_batch_id = b.id""",
    )
    assert batch == [
        (
            t.ingredient_id("salsa_verde"),
            t.PRODUCED_QTY,
            Decimal(4000),
            d.PRODUCTION.unit_cost.quantize(Decimal("0.000001"))
            if d.PRODUCTION.unit_cost is not None
            else None,
        ),
    ]


def test_todays_price_rise_is_the_mocks(conn: Conn) -> None:
    price = _rows(
        conn,
        """select unit_price_net from ingredient_price
           where ingredient_id = %s and effective_to is null""",
        t.ingredient_id(t.PRICE_RISE),
    )
    assert price == [(d.unit_cost(t.PRICE_RISE),)]
