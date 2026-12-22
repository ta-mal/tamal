"""TM-1376: a cost the statement counts as $0 is always said, with how much or how many (`quality.missing_es`).

March 2026, the tenant, dishes and helpers of test_income_statement_db: X and Y have a recipe, Z has none; a gross of 11600 is
10000 without IVA.
"""

# ruff: noqa: E501

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)
from test_income_statement_db import Sales, d, get

pytestmark = pytest.mark.db

CASH = [{"method": "cash", "amount": 1}]


def said(w: World, **params: Any) -> list[str]:
    """The sentences of March about missing costs (the payroll ones are test_income_statement_db's)."""
    r = get(w, **params)
    assert r.status_code == 200, r.text
    return [
        m for m in r.json()["total"]["quality"]["missing_es"] if not m.startswith("Falta la nómina")
    ]


def ingredient(w: World, name: str) -> UUID:
    row = w.admin.execute(
        "insert into public.ingredient (tenant_id, name, base_unit) values (%s, %s, 'g') returning id",
        (w.mine.tenant, name),
    ).fetchone()
    assert row
    return UUID(str(row[0]))


def unpriced(
    w: World,
    loc: UUID,
    ing: UUID,
    kind: str,
    day: int,
    qty: int,
    *,
    order: UUID | None = None,
    line: UUID | None = None,
) -> None:
    """A movement with no value: the ingredient had no price."""
    source = {"sale": "order_line", "sale_return": "order_line", "waste": "waste"}.get(
        kind, "stock_count"
    )
    w.admin.execute(
        """insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, occurred_at, business_date,
                                              source_type, source_id, source_line_id)
           values (%s, %s, %s, %s::app.stock_movement_kind, %s, %s, %s, %s, %s, %s)""",
        (w.mine.tenant, loc, ing, kind, qty, datetime(2026, 3, day, 18, 0, tzinfo=UTC), d(day), source, order or uuid4(),
         line or uuid4()),
    )  # fmt: skip


def failed(w: World, line: UUID) -> None:
    w.admin.execute(
        "insert into public.sale_depletion_failure (tenant_id, line_id, reason) values (%s, %s, 'no yield')",
        (w.mine.tenant, line),
    )


def sale(s: Sales, loc: UUID, day: int, *dishes: tuple[str, int], **kw: Any) -> dict[str, UUID]:
    return s.order(loc, day, [{"dish": dish, "gross": gross} for dish, gross in dishes], CASH, **kw)


def test_any_sale_with_no_recipe_says_its_pesos(w: World) -> None:
    s = Sales(w)
    # 1,250 of Z in 101,250 of sales: 1.2 %
    sale(s, w.loc, 5, ("X", 11_600_000), ("Z", 145_000))
    assert said(w, location_id=str(w.loc)) == [
        "$1,250 de ventas sin receta: su costo cuenta como $0"
    ]


def test_from_ten_percent_only_the_margin_sentence_shows(w: World) -> None:
    s = Sales(w)
    sale(s, w.loc, 5, ("X", 1_044_000), ("Z", 116_000))  # 1,000 of 10,000
    assert said(w, location_id=str(w.loc)) == [
        "Margen poco confiable: 10 % de las ventas no tiene receta"
    ]


def test_ingredients_with_no_price_are_counted_once_each(w: World) -> None:
    s = Sales(w)
    o = sale(s, w.loc, 5, ("X", 11600))
    salsa, queso, masa = (ingredient(w, n) for n in ("Salsa", "Queso", "Masa"))
    unpriced(w, w.loc, salsa, "sale", 5, -3, order=o["order"], line=o["line0"])
    unpriced(w, w.loc, salsa, "waste", 6, -1)
    one = "1 insumo sin precio: su costo cuenta como $0"
    assert said(w, location_id=str(w.loc)) == [one]
    unpriced(w, w.loc, queso, "waste", 7, -1)
    unpriced(w, w.loc, masa, "count_adjustment", 7, -1)
    assert said(w, location_id=str(w.loc)) == ["3 insumos sin precio: su costo cuenta como $0"]


def test_an_unpriced_sale_given_back_or_a_waste_undone_says_nothing(w: World) -> None:
    s = Sales(w)
    o = sale(s, w.loc, 5, ("X", 11600))
    salsa = ingredient(w, "Salsa")
    unpriced(w, w.loc, salsa, "sale", 5, -3, order=o["order"], line=o["line0"])
    unpriced(w, w.loc, salsa, "sale_return", 5, 3, order=o["order"], line=o["line0"])
    entry = uuid4()
    unpriced(w, w.loc, salsa, "waste", 6, -1, order=entry, line=entry)
    unpriced(w, w.loc, salsa, "waste", 6, 1, order=entry)
    assert said(w, location_id=str(w.loc)) == []


def test_lines_not_discounted_from_stock_are_said(w: World) -> None:
    s = Sales(w)
    o = sale(s, w.loc, 5, ("X", 11600), ("Y", 11600))
    failed(w, o["line0"])
    assert said(w, location_id=str(w.loc)) == [
        "1 línea de venta no se descontó del inventario: su costo cuenta como $0"
    ]
    failed(w, o["line1"])
    assert said(w, location_id=str(w.loc)) == [
        "2 líneas de venta no se descontaron del inventario: su costo cuenta como $0"
    ]


def test_a_failure_that_left_no_cost_out_says_nothing(w: World) -> None:
    s = Sales(w)
    # its stock was taken (what failed is the void's return): the cost is in the statement
    o = sale(s, w.loc, 5, ("X", 11600))
    s.move(w.loc, "sale", 5, 1, 10, line=o["line0"])
    failed(w, o["line0"])
    # an open order: no sale and no cost yet
    held = sale(s, w.loc, 5, ("X", 11600), status="open")
    failed(w, held["line0"])
    assert said(w, location_id=str(w.loc)) == []


def test_all_together_over_several_locations_and_by_day(w: World) -> None:
    s = Sales(w)
    a = sale(s, w.loc, 5, ("X", 11_600_000), ("Z", 58_000))  # 500 with no recipe
    b = sale(s, w.loc2, 6, ("X", 11_600_000), ("Z", 87_000))  # 750
    salsa = ingredient(w, "Salsa")
    unpriced(w, w.loc, salsa, "sale", 5, -1, order=a["order"], line=a["line0"])
    unpriced(w, w.loc2, salsa, "waste", 6, -1)  # the same ingredient in both: 1
    failed(w, b["line0"])
    recipe = "$1,250 de ventas sin receta: su costo cuenta como $0"
    price = "1 insumo sin precio: su costo cuenta como $0"
    stock = "1 línea de venta no se descontó del inventario: su costo cuenta como $0"
    assert said(w) == [recipe, price, stock]
    assert said(w, location_id=str(w.loc)) == [
        "$500 de ventas sin receta: su costo cuenta como $0",
        price,
    ]
    days = get(w, location_id=str(w.loc2), granularity="day").json()["periods"]
    assert [m for m in days[5]["quality"]["missing_es"] if "$0" in m] == [
        "$750 de ventas sin receta: su costo cuenta como $0",
        price,
        stock,
    ]
    assert not [m for m in days[6]["quality"]["missing_es"] if "$0" in m]


def test_a_period_with_all_its_costs_says_nothing_new(w: World) -> None:
    s = Sales(w)
    o = sale(s, w.loc, 5, ("X", 11600))
    s.move(w.loc, "sale", 5, 1, 10, line=o["line0"])
    s.move(w.loc, "waste", 6, 1, 10)
    assert said(w, location_id=str(w.loc)) == []


# TM-1377: what is not in the profit at all -----------------------------------------------------------------------------------


def purchase(
    w: World,
    loc: UUID,
    day: int,
    total: int,
    *,
    status: str = "confirmed",
    linked: bool = False,
    reverses: UUID | None = None,
) -> UUID:
    """A purchase of one line of `total` centavos, linked to an ingredient or not."""
    t = w.mine.tenant
    supplier = w.admin.execute(
        "insert into public.supplier (tenant_id, name, kind) values (%s, %s, 'market') returning id",
        (t, f"Proveedor {uuid4().hex[:8]}"),
    ).fetchone()
    assert supplier
    doc = w.admin.execute(
        """insert into public.purchase_doc (tenant_id, supplier_id, kind, location_id, status, document_date, reverses_purchase_id)
           values (%s, %s, 'manual', %s, %s::app.purchase_status, %s, %s) returning id""",
        (t, supplier[0], loc, status, d(day), reverses),
    ).fetchone()
    assert doc
    w.admin.execute(
        """insert into public.purchase_line (tenant_id, purchase_doc_id, description, qty, unit, unit_price_net, ingredient_id,
                                             line_total, match)
           values (%s, %s, 'HIELO', 1, 'pza', %s, %s, %s, %s)""",
        (t, doc[0], total / 100, ingredient(w, f"Hielo {uuid4().hex[:8]}") if linked else None, total,
         "matched" if linked else "unmatched"),
    )  # fmt: skip
    return UUID(str(doc[0]))


def hold(w: World, loc: UUID, day: int, order: UUID) -> None:
    """The gap the push writes for a flagged order (app.pos_sales_project)."""
    w.admin.execute(
        """insert into public.pos_sales_gap (tenant_id, location_id, order_id, business_date, reason, detail)
           values (%s, %s, %s, %s, 'held: sync_conflict', 'flagged')""",
        (w.mine.tenant, loc, order, d(day)),
    )


def test_confirmed_purchases_with_no_ingredient_say_their_pesos(w: World) -> None:
    purchase(w, w.loc, 5, 12_000)
    purchase(w, w.loc, 6, 500_000, linked=True)
    purchase(w, w.loc, 7, 700_000, status="draft")
    purchase(w, w.loc2, 8, 3_050)
    assert said(w, location_id=str(w.loc)) == [
        "$120 de compras sin insumo no se restan: captúralas como gasto"
    ]
    assert said(w) == ["$150.50 de compras sin insumo no se restan: captúralas como gasto"]
    lines = get(w).json()["total"]["lines"]
    assert lines["net_profit"] == 0  # said, never subtracted


@pytest.mark.parametrize("original", ["confirmed", "reversed"])
def test_a_reversed_purchase_does_not_count_nor_does_its_reversal(w: World, original: str) -> None:
    first = purchase(w, w.loc, 5, 12_000, status=original)
    purchase(w, w.loc, 6, 12_000, reverses=first)
    assert said(w, location_id=str(w.loc)) == []


def test_orders_held_for_review_are_counted_until_cleared(w: World) -> None:
    s = Sales(w)
    one = sale(s, w.loc, 5, ("X", 11600), facts=False)["order"]
    hold(w, w.loc, 5, one)
    assert said(w, location_id=str(w.loc)) == ["1 cuenta en revisión no suma ventas ni costos"]
    two = sale(s, w.loc2, 6, ("X", 11600), facts=False)["order"]
    hold(w, w.loc2, 6, two)
    assert said(w) == ["2 cuentas en revisión no suman ventas ni costos"]
    # cleared: the push writes its facts and drops the gap
    s.write_facts(one, "closed")
    w.admin.execute("delete from public.pos_sales_gap where order_id = %s", (one,))
    assert said(w, location_id=str(w.loc)) == []


def test_a_held_change_of_an_order_that_still_counts_or_never_would_is_not_said(w: World) -> None:
    s = Sales(w)
    # it keeps its last clean facts, so it does add its sale
    counted = sale(s, w.loc, 5, ("X", 11600))["order"]
    hold(w, w.loc, 5, counted)
    cancelled = sale(s, w.loc, 5, ("X", 11600), status="cancelled", facts=False)["order"]
    hold(w, w.loc, 5, cancelled)
    # not a hold: another reason of the review list
    other = sale(s, w.loc, 5, ("X", 11600), facts=False)["order"]
    w.admin.execute(
        """insert into public.pos_sales_gap (tenant_id, location_id, order_id, business_date, reason, detail)
           values (%s, %s, %s, %s, 'before cut-over', 'x')""",
        (w.mine.tenant, w.loc, other, d(5)),
    )
    assert said(w, location_id=str(w.loc)) == []
