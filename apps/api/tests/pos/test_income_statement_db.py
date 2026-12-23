"""TM-196: the income statement over the API (`GET /v1/finance/income-statement`), against the database.

One fixed month of the test's OWN tenant, March 2026 (a Sunday the 1st; a past month, as the payroll check stops at each location's
business today). Its POS rows (orders, lines, payments) and the sales facts the product reads (`sale_ticket`, `sale_line`, what a
push projects; app.v_daily_sales) are written straight into the tables as the owner: the push, its devices and PINs belong to the
POS and are not touched. Every number the statement must give is written BY HAND below, with its arithmetic, and the routes are
asserted against those literals.

The month, Mon-Sun weeks cut to the month: W1 = Sun 1, W2 = 2-8, W3 = 9-15, W4 = 16-22, W5 = 23-29, W6 = 30-31. The dishes: X and
Y have a recipe, Z has none. IVA is 16 %: a line's gross 11600 is 10000 without IVA and 1600 of IVA.
"""

# ruff: noqa: E501

import calendar
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w` and `pins`)
from pin_session_rig import Pins
from route_rig import auth

pytestmark = pytest.mark.db

URL = "/v1/finance/income-statement"
ES_MONTHS = [
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
]
FEE_PCT = Decimal("3.5")  # the tenant's default card fee (app.card_fee_pct): 3.5 % + 16 % IVA on it
MONTH = {"start": "2026-03-01", "end": "2026-03-31"}


def d(day: int) -> str:
    return f"2026-03-{day:02d}"


class Sales:
    """Writes POS facts of one tenant straight into the tables."""

    def __init__(self, w: World, rate: str = "0.16") -> None:
        self.w = w
        self.rate = Decimal(rate)  # the IVA the POS lines carry
        self.vat = float(1 + self.rate)
        self.items: dict[str, UUID] = {}
        self.orders: dict[UUID, tuple[UUID, int, list[dict[str, Any]], dict[str, UUID]]] = {}
        self.ing = self.one(
            "insert into public.ingredient (tenant_id, name, base_unit) values (%s, 'Maiz', 'g') returning id",
            w.mine.tenant,
        )
        for name, recipe in (("X", True), ("Y", True), ("Z", False)):
            item = self.one(
                "insert into public.menu_item (tenant_id, name) values (%s, %s) returning id",
                w.mine.tenant,
                f"Platillo {name}",
            )
            self.items[name] = item
            if recipe:
                w.admin.execute(
                    "insert into public.recipe (tenant_id, menu_item_id, recipe_version, status) values (%s, %s, 1, 'confirmed')",
                    (w.mine.tenant, item),
                )

    def one(self, sql: str, *args: Any) -> Any:
        row = self.w.admin.execute(sql, args).fetchone()
        assert row is not None
        return row[0]

    def order(
        self,
        loc: UUID,
        day: int,
        lines: list[dict[str, Any]],
        pays: Sequence[dict[str, Any]] = (),
        *,
        status: str = "closed",
        facts: bool = True,
    ) -> dict[str, UUID]:
        """lines: dish, gross, disc (own discount), void. net = gross - disc and the IVA inside it, as the POS stores them.
        A closed or cancelled order also gets its sales facts (a paid / cancelled ticket and its lines), unless facts=False: a held order,
        whose facts are not written until a person clears it; an open order has none until `close`."""
        w, t, order = self.w, self.w.mine.tenant, uuid4()
        check, dev, staff = uuid4(), uuid4(), uuid4()
        opened = datetime(2026, 3, day, 18, 0, tzinfo=UTC)
        w.admin.execute(
            """insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by,
                                             assigned_to, device_id, cancelled_at, closed_at, client_updated_at, change_seq)
               values (%s, %s, %s, %s, %s, 'dine_in', %s, %s, %s, %s, %s, %s, %s, %s, 0)""",
            (order, t, loc, d(day), f"T-{order.hex[:8]}", status, opened, staff, staff, dev,
             opened if status == "cancelled" else None, opened if status == "closed" else None, opened),
        )  # fmt: skip
        w.admin.execute(
            "insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values (%s, %s, %s, %s, 1)",
            (check, t, loc, order),
        )
        ids = {}
        for n, ln in enumerate(lines):
            net = ln["gross"] - ln.get("disc", 0)
            tax = net - round(net / self.vat)  # the IVA inside the net (money rule 5)
            lid = uuid4()
            ids[f"line{n}"] = lid
            w.admin.execute(
                """insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                       tax_rate, created_at_device, created_by, device_id, void_at, void_by, void_reason_code, void_was_prepared,
                       gross, discount_total, net, tax)
                   values (%s, %s, %s, %s, %s, %s, 'Platillo', 1, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (lid, t, loc, order, check, self.items[ln["dish"]], ln["gross"], self.rate, opened, staff, dev,
                 opened if ln.get("void") else None, staff if ln.get("void") else None,
                 "error" if ln.get("void") else None, True if ln.get("void") else None,
                 ln["gross"], ln.get("disc", 0), 0 if ln.get("void") else net, 0 if ln.get("void") else tax),
            )  # fmt: skip
        for p in pays:
            w.admin.execute(
                """insert into public.pos_payment (tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip,
                       created_at_device, created_by, device_id, reversal_at, reversal_by, reversal_reason_code)
                   values (%s, %s, %s, %s, %s, %s::app.payment_method, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (t, loc, order, check, uuid4(), p["method"], p["amount"], p.get("tip", 0), opened, staff, dev,
                 opened if p.get("reversed") else None, staff if p.get("reversed") else None,
                 "error" if p.get("reversed") else None),
            )  # fmt: skip
        self.orders[order] = (loc, day, lines, ids)
        if facts and status in ("closed", "cancelled"):
            self.write_facts(order, status)
        return ids | {"order": order}

    def write_facts(self, order: UUID, status: str) -> None:
        """What the push projects of an order into the sales facts (app.pos_sales_project): a paid ticket whose total is the live nets."""
        w, t = self.w, self.w.mine.tenant
        loc, day, lines, ids = self.orders[order]
        nets = [ln["gross"] - ln.get("disc", 0) for ln in lines]
        live = [n for n, ln in zip(nets, lines, strict=True) if not ln.get("void")]
        taxes = [n - round(n / self.vat) for n in live]
        source, batch = w.admin.execute(
            "select source_id, batch_id from app.pos_sales_batch(%s, %s, %s)", (t, loc, d(day))
        ).fetchone()  # type: ignore[misc]
        ticket = self.one(
            """insert into public.sale_ticket (tenant_id, location_id, source_id, external_id, batch_id, business_date, subtotal, discount,
                   tax, tip, total, status)
               values (%s, %s, %s, %s, %s, %s, %s, 0, %s, 0, %s, %s::app.ticket_status) returning id""",
            t, loc, source, str(order), batch, d(day), sum(live) - sum(taxes), sum(taxes), sum(live),
            "paid" if status == "closed" else "cancelled",
        )  # fmt: skip
        for n, ln in enumerate(lines):
            net = nets[n]
            w.admin.execute(
                """insert into public.sale_line (tenant_id, location_id, source_id, batch_id, ticket_id, menu_item_id, qty, unit_price,
                       discount, tax, net, is_void)
                   values (%s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s, %s)""",
                (t, loc, source, batch, ticket, self.items[ln["dish"]], ln["gross"], ln.get("disc", 0),
                 0 if ln.get("void") else net - round(net / self.vat), net, bool(ln.get("void"))),
            )  # fmt: skip
        _ = ids

    def close(self, order: UUID) -> None:
        """An open order is paid and closed: its facts are written now."""
        w = self.w
        w.admin.execute(
            "update public.pos_order set status = 'closed', closed_at = opened_at + interval '1 hour' where id = %s",
            (order,),
        )
        self.write_facts(order, "closed")

    def move(
        self,
        loc: UUID,
        kind: str,
        day: int,
        qty: int,
        cost: int,
        *,
        line: UUID | None = None,
        order: UUID | None = None,
    ) -> None:
        """A stock movement: qty units at `cost` pesos each (value in centavos, negative when it goes out)."""
        sign = 1 if kind in ("sale_return", "purchase") else -1
        if (
            order is None and line is not None
        ):  # a line's movement is the order's, as the depletion writes it
            order = next(o for o, (_, _, _, ids) in self.orders.items() if line in ids.values())
        t = self.w.mine.tenant
        self.w.admin.execute(
            """insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                   business_date, source_type, source_id, source_line_id)
               values (%s, %s, %s, %s::app.stock_movement_kind, %s, %s, %s, %s, %s, %s, %s, %s)""",
            (t, loc, self.ing, kind, sign * qty, cost, sign * qty * cost * 100,
             datetime(2026, 3, day, 18, 0, tzinfo=UTC), d(day),
             "waste" if kind == "waste" else "order_line", order or uuid4(), None if kind == "waste" else line),
        )  # fmt: skip


def _payroll(w: World, loc: UUID, start: int, end: int, amount: int) -> None:
    w.admin.execute(
        "insert into public.payroll_entry (tenant_id, location_id, period_start, period_end, amount) values (%s, %s, %s, %s, %s)",
        (w.mine.tenant, loc, d(start), d(end), amount),
    )


def month_a(w: World) -> Sales:
    """The month of location `w.loc`, with the arithmetic of every line in the comments."""
    s = Sales(w)
    a = w.loc
    card, cash = "card", "cash"
    # O1, Mon 2: X 11600 (10000 w/o IVA) + Z 5800 with a 580 discount (net 5220 -> 4500 w/o IVA; discount 5000 - 4500 = 500 w/o IVA)
    o1 = s.order(a, 2, [{"dish": "X", "gross": 11600}, {"dish": "Z", "gross": 5800, "disc": 580}],
                 [{"method": card, "amount": 16820, "tip": 1000}])  # fmt: skip
    # O2, Mon 2: Y 23200 (20000 w/o IVA), cash with a 500 tip
    o2 = s.order(
        a, 2, [{"dish": "Y", "gross": 23200}], [{"method": cash, "amount": 23200, "tip": 500}]
    )
    # O3, Tue 3: X 11600 (10000); a Y 23200 voided (counts for nothing). Paid by card 11600 + tip 300, REVERSED, then cash 11600 + tip 200
    o3 = s.order(a, 3, [{"dish": "X", "gross": 11600}, {"dish": "Y", "gross": 23200, "void": True}],
                 [{"method": card, "amount": 11600, "tip": 300, "reversed": True}, {"method": cash, "amount": 11600, "tip": 200}])  # fmt: skip
    # O4, Tue 3: CANCELLED, X 11600: no sale
    s.order(a, 3, [{"dish": "X", "gross": 11600}], status="cancelled")
    # O5, Mon 9: Y 23200 with a 3200 discount: net 20000, 17241 w/o IVA (20000 / 1.16 = 17241.38); gross w/o IVA 20000, so discount 2759. Card 20000 + tip 3000
    o5 = s.order(
        a,
        9,
        [{"dish": "Y", "gross": 23200, "disc": 3200}],
        [{"method": card, "amount": 20000, "tip": 3000}],
    )
    # O6, Sun 15: Z 11600 (10000 w/o IVA). Card 7000 + tip 500, cash 4600
    s.order(
        a,
        15,
        [{"dish": "Z", "gross": 11600}],
        [{"method": card, "amount": 7000, "tip": 500}, {"method": cash, "amount": 4600}],
    )
    # O7, Tue 31: X 5800 (5000 w/o IVA), cash
    o7 = s.order(a, 31, [{"dish": "X", "gross": 5800}], [{"method": cash, "amount": 5800}])
    # Cost of goods (what the recipes took, at cost): X 3 x 10 = 3000, Y 3 x 15 = 4500, X 1 x 15 = 1500
    s.move(a, "sale", 2, 3, 10, line=o1["line0"])  # O1 X
    s.move(a, "sale", 2, 3, 15, line=o2["line0"])  # O2 Y
    s.move(a, "sale", 3, 3, 10, line=o3["line0"])  # O3 X
    s.move(a, "sale", 3, 3, 15, line=o3["line1"])  # O3 Y, voided after it was made
    s.move(
        a, "sale_return", 16, 3, 15, line=o3["line1"]
    )  # ...given back on Mon 16, but it belongs to the sale's day, Tue 3
    s.move(a, "waste", 16, 3, 15)  # ...and thrown away: waste 4500 on the 16th
    s.move(a, "sale", 9, 3, 15, line=o5["line0"])  # O5 Y
    s.move(a, "sale", 31, 1, 15, line=o7["line0"])  # O7 X
    s.move(a, "waste", 9, 1, 9)  # spoilage on the 9th: 900
    _ = o1, o2
    # Expenses: the drawer's cash out (Maintenance 2500, Tue 4), two by hand (Supplies 800 on the 10th, 200 on the 20th)
    w.cash("cash_out", 2500, category=w.cat("Mantenimiento"), at="2026-03-04T15:00:00Z")
    for day, amount in ((10, 800), (20, 200)):
        r = w.api.post("/v1/finance/expenses", headers=w.as_(w.mine), json={
            "location_id": str(a), "category_id": str(w.cat("Insumos")), "amount": amount, "business_date": d(day), "payment_method": "cash"})  # fmt: skip
        assert r.status_code == 201, r.text
    # Rent 31007 a month (a leftover of 7 centavos): 1000 a day for 30 days and 1007 on the 31st
    # (a past month is closed to the routes, so the rent and the payroll are written as the owner)
    w.admin.execute(
        "insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, starts_on) values (%s, %s, %s, 'Renta', 31007, 'monthly', %s)",
        (w.mine.tenant, a, w.cat("Renta"), d(1)),
    )
    # Payroll for two weeks only: 40000 over Mon 2-Sun 8 (5714 x 6 + 5716), 21000 over Mon 16-Sun 22 (3000 a day)
    for start, end, amount in ((2, 8, 40000), (16, 22, 21000)):
        _payroll(w, a, start, end, amount)
    return s


def month_b(w: World, s: Sales) -> None:
    """A second location: X 11600 (10000) paid by card 11600 (fee 11600 x 0.0406 = 470.96 -> 471), cost 2000, an expense of 500 in Otros."""
    b = w.loc2
    o = s.order(b, 5, [{"dish": "X", "gross": 11600}], [{"method": "card", "amount": 11600}])
    s.move(b, "sale", 5, 2, 10, line=o["line0"])
    w.admin.execute(
        "insert into public.expense (tenant_id, location_id, category_id, amount, business_date) values (%s, %s, %s, 500, %s)",
        (w.mine.tenant, b, w.cat("Otros"), d(5)),
    )


def name_of(w: World, loc: UUID) -> str:
    row = w.admin.execute("select name from public.location where id = %s", (loc,)).fetchone()
    assert row is not None
    return str(row[0])


def missing_sentences(w: World, runs: list[tuple[UUID, int, int]]) -> list[str]:
    """The sentences of runs (location, first day, last day of March) when several locations are summed, by first day then name."""
    ordered = sorted(runs, key=lambda r: (r[1], name_of(w, r[0])))
    return [
        f"Falta la nómina de {name_of(w, loc)} del {a} de marzo"
        if a == z
        else f"Falta la nómina de {name_of(w, loc)} del {a} al {z} de marzo"
        for loc, a, z in ordered
    ]


def get(w: World, who: Any = None, **params: Any) -> Any:
    return w.api.get(URL, params=MONTH | params, headers=w.as_(who or w.mine))


# The month of location A, by hand -------------------------------------------------------------------------------------------
# net_sales   = 10000 + 4500 (O1) + 20000 (O2) + 10000 (O3) + 17241 (O5) + 10000 (O6) + 5000 (O7) = 76741     (O4 is cancelled, O3's Y is voided)
# cost        = 3000 + 4500 (2nd) + 3000 + 4500 - 4500 (the return, on the sale's day) + 4500 + 1500 = 16500
# gross_profit= 76741 - 16500 - 5400 (waste, TM-1356) = 54841
# expenses    = rent 31007 + maintenance 2500 + supplies 800 + 200 = 34507
# payroll     = 40000 + 21000 = 61000
# card_fees   = per day, half up: 17820 x 0.035 x 1.16 = 723.49 -> 723 (O1); the reversed card pays nothing; 23000 x 0.0406 = 933.8 -> 934 (O5);
#               7500 x 0.0406 = 304.5 -> 305 (O6, half up) = 1962
# net_profit  = 54841 - 34507 - 61000 - 1962 = -42628;  net_margin = -42628 / 76741 x 100 = -55.5479
# tips        = 1000 + 500 + 200 + 3000 + 500 = 5200 (the reversed payment's 300 is not a tip)
# discounts   = 500 + 2759 = 3259;  waste = 900 + 4500 = 5400
# without recipe: Z = 4500 + 10000 = 14500 of 76741 = 18.8947 %
MONTH_A = {
    "net_sales": 76741, "cost_of_goods": 16500, "gross_profit": 54841,
    "expenses_by_category": [("Renta", 31007), ("Mantenimiento", 2500), ("Insumos", 1000)],
    "expenses": 34507, "payroll": 61000, "card_fees": 1962, "net_profit": -42628, "net_margin_pct": "-55.5479",
    "tips": 5200, "discounts": 3259, "waste_value": 5400, "inventory_shortage": 0,
}  # fmt: skip
MISSING_MONTH = [
    "Falta la nómina del 1 de marzo",
    "Falta la nómina del 9 al 15 de marzo",
    "Falta la nómina del 23 al 31 de marzo",
]


def lines_of(period: dict[str, Any]) -> dict[str, Any]:
    ln = dict(period["lines"])
    # by terminal (TM-1400, test_card_terminals_db.py): only that it adds up to the line
    assert sum(x["fee"] for x in ln.pop("card_fees_by_terminal")) == ln["card_fees"]
    ln["expenses_by_category"] = [(c["name"], c["amount"]) for c in ln["expenses_by_category"]]
    return ln


def test_the_demo_month_matches_the_hand_numbers_line_by_line(w: World) -> None:
    month_a(w)
    r = get(w, location_id=str(w.loc))
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["location_id"], body["start"], body["end"], body["granularity"]) == (
        str(w.loc),
        "2026-03-01",
        "2026-03-31",
        "total",
    )
    assert body["periods"] == [body["total"]] and (
        body["total"]["start"],
        body["total"]["end"],
    ) == ("2026-03-01", "2026-03-31")
    assert lines_of(body["total"]) == MONTH_A
    q = body["total"]["quality"]
    assert q["cogs_basis"] == "theoretical" and q["sales_without_recipe_pct"] == "18.8947"
    # the payroll weeks leave the 1st, the 9th-15th and the 23rd-31st: three runs; 19 % has no recipe
    assert q["missing_es"] == [
        *MISSING_MONTH,
        "Margen poco confiable: 19 % de las ventas no tiene receta",
    ]


# W1 Sun 1 | W2 Mon 2-Sun 8 | W3 9-15 | W4 16-22 | W5 23-29 | W6 30-31, by hand
#   net_sales   0 | 10000+4500+20000+10000 = 44500 | 17241+10000 = 27241 | 0 | 0 | 5000          (sum 76741)
#   cost        0 | 3000+4500+3000+4500-4500 = 10500 | 4500 | 0 (the return is on the 3rd) | 0 | 1500   (sum 16500)
#   expenses    1000 | 7000+2500 = 9500 | 7000+800 = 7800 | 7000+200 = 7200 | 7000 | 1000+1007 = 2007   (sum 34507)
#   payroll     0 | 40000 | 0 | 21000 | 0 | 0                                                    (sum 61000)
#   waste       0 | 0 | 900 | 4500 | 0 | 0                                                      (sum 5400)
#   card_fees   0 | 723 | 934+305 = 1239 | 0 | 0 | 0                                              (sum 1962)
#   net_profit  -1000 | 44500-10500-9500-40000-723 = -16223 | 27241-4500-900-7800-1239 = 12802 | -7200-21000-4500 = -32700 | -7000 | 5000-1500-2007 = 1493   (sum -42628)
WEEKS = [
    ("2026-03-01", "2026-03-01", 0, 0, 1000, 0, 0, -1000, ["Falta la nómina del 1 de marzo"]),
    ("2026-03-02", "2026-03-08", 44500, 10500, 9500, 40000, 723, -16223, ["Margen poco confiable: 10 % de las ventas no tiene receta"]),
    ("2026-03-09", "2026-03-15", 27241, 4500, 7800, 0, 1239, 12802, ["Falta la nómina del 9 al 15 de marzo", "Margen poco confiable: 37 % de las ventas no tiene receta"]),
    ("2026-03-16", "2026-03-22", 0, 0, 7200, 21000, 0, -32700, []),
    ("2026-03-23", "2026-03-29", 0, 0, 7000, 0, 0, -7000, ["Falta la nómina del 23 al 29 de marzo"]),
    ("2026-03-30", "2026-03-31", 5000, 1500, 2007, 0, 0, 1493, ["Falta la nómina del 30 al 31 de marzo"]),
]  # fmt: skip
SUM_KEYS = (
    "net_sales",
    "cost_of_goods",
    "gross_profit",
    "expenses",
    "payroll",
    "card_fees",
    "net_profit",
    "tips",
    "discounts",
    "waste_value",
)


def test_weeks_are_monday_to_sunday_cut_to_the_range_and_add_up_to_the_month(w: World) -> None:
    month_a(w)
    body = get(w, location_id=str(w.loc), granularity="week").json()
    assert [(p["start"], p["end"]) for p in body["periods"]] == [(s, e) for s, e, *_ in WEEKS]
    wasted = [0, 0, 900, 4500, 0, 0]
    for p, (_, _, sales, cogs, exp, pay, fees, net, missing), waste in zip(
        body["periods"], WEEKS, wasted, strict=True
    ):
        ln = p["lines"]
        assert (ln["net_sales"], ln["cost_of_goods"], ln["gross_profit"], ln["expenses"], ln["payroll"], ln["card_fees"], ln["net_profit"]) == (
            sales, cogs, sales - cogs - waste, exp, pay, fees, net), p["start"]  # fmt: skip
        assert p["quality"]["missing_es"] == missing, p["start"]
    assert [p["lines"]["waste_value"] for p in body["periods"]] == [0, 0, 900, 4500, 0, 0]
    assert [p["lines"]["tips"] for p in body["periods"]] == [0, 1700, 3500, 0, 0, 0]
    assert [p["lines"]["discounts"] for p in body["periods"]] == [0, 500, 2759, 0, 0, 0]
    # the days of a week are in it by category: week 2 holds 7 days of rent and the maintenance
    assert lines_of(body["periods"][1])["expenses_by_category"] == [
        ("Renta", 7000),
        ("Mantenimiento", 2500),
    ]
    assert lines_of(body["periods"][3])["expenses_by_category"] == [
        ("Renta", 7000),
        ("Insumos", 200),
    ]
    assert lines_of(body["total"]) == MONTH_A  # the total is always the whole range
    for key in SUM_KEYS:
        assert sum(p["lines"][key] for p in body["periods"]) == MONTH_A[key], key


def test_days_and_the_month_hold_the_same_identity_and_the_days_add_up_to_the_month(
    w: World,
) -> None:
    month_a(w)
    days = get(w, location_id=str(w.loc), granularity="day").json()
    month = get(w, location_id=str(w.loc), granularity="month").json()
    assert len(days["periods"]) == 31
    assert [p["start"] for p in days["periods"]] == [d(n) for n in range(1, 32)] and all(
        p["start"] == p["end"] for p in days["periods"]
    )
    for body in (days, month):
        for p in [*body["periods"], body["total"]]:
            ln = p["lines"]
            assert ln["gross_profit"] == ln["net_sales"] - ln["cost_of_goods"] - ln["waste_value"]
            assert (
                ln["net_profit"]
                == ln["gross_profit"] - ln["expenses"] - ln["payroll"] - ln["card_fees"]
            ), p["start"]
            assert ln["expenses"] == sum(c["amount"] for c in ln["expenses_by_category"])
            amounts = [c["amount"] for c in ln["expenses_by_category"]]
            assert amounts == sorted(amounts, reverse=True) and all(a > 0 for a in amounts)
    for key in SUM_KEYS:
        assert sum(p["lines"][key] for p in days["periods"]) == MONTH_A[key], key
    # a day, by hand: Mon 2 = sales 34500 (10000+4500+20000), cost 7500 (3000+4500), rent 1000, payroll 5714, fee 723
    mon2 = days["periods"][1]["lines"]
    assert (mon2["net_sales"], mon2["cost_of_goods"], mon2["expenses"], mon2["payroll"], mon2["card_fees"], mon2["net_profit"]) == (
        34500, 7500, 1000, 5714, 723, 34500 - 7500 - 1000 - 5714 - 723)  # fmt: skip
    # the 8th is the payroll week's last day: the leftover (40000 - 6 x 5714 = 5716); the 31st the rent's (1007)
    assert (
        days["periods"][7]["lines"]["payroll"] == 5716
        and days["periods"][30]["lines"]["expenses"] == 1007
    )
    # the month granularity is one period equal to the total; a range inside a month is cut to it
    assert month["periods"] == [month["total"]] and lines_of(month["total"]) == MONTH_A
    part = get(
        w, location_id=str(w.loc), start="2026-03-10", end="2026-03-12", granularity="week"
    ).json()
    assert [(p["start"], p["end"]) for p in part["periods"]] == [("2026-03-10", "2026-03-12")]


def test_without_a_location_it_is_the_sum_of_every_location_and_location_id_is_null(
    w: World,
) -> None:
    s = month_a(w)
    month_b(w, s)
    both = get(w).json()
    assert both["location_id"] is None
    # A + B: sales 76741 + 10000, cost 16500 + 2000, waste 5400, expenses 34507 + 500, payroll 61000, fees 1962 + 471 (11600 x 0.0406 = 470.96)
    ln = lines_of(both["total"])
    assert (ln["net_sales"], ln["cost_of_goods"], ln["gross_profit"], ln["expenses"], ln["payroll"], ln["card_fees"], ln["net_profit"]) == (
        86741, 18500, 62841, 35007, 61000, 2433, 62841 - 35007 - 61000 - 2433)  # fmt: skip
    assert ln["expenses_by_category"] == [
        ("Renta", 31007),
        ("Mantenimiento", 2500),
        ("Insumos", 1000),
        ("Otros", 500),
    ]
    assert ln["net_profit"] == -35599 and ln["net_margin_pct"] == "-41.0406"  # -35599 / 86741 x 100
    assert both["total"]["quality"]["sales_without_recipe_pct"] == "16.7164"  # 14500 / 86741
    # the same location alone is still the month of A, and B alone is B
    assert lines_of(get(w, location_id=str(w.loc)).json()["total"]) == MONTH_A
    only_b = get(w, location_id=str(w.loc2)).json()
    assert (
        only_b["location_id"],
        only_b["total"]["lines"]["net_sales"],
        only_b["total"]["lines"]["card_fees"],
    ) == (str(w.loc2), 10000, 471)
    # a day of each, summed
    day5 = get(w, granularity="day").json()["periods"][4]["lines"]
    assert (day5["net_sales"], day5["card_fees"], day5["expenses"]) == (
        10000 + 0,
        471,
        500 + 1000,
    )  # A's rent that day is 1000
    # payroll is missing per location: A's three runs and all of B's month, each naming its location
    assert both["total"]["quality"]["missing_es"][:4] == missing_sentences(
        w, [(w.loc, 1, 1), (w.loc2, 1, 31), (w.loc, 9, 15), (w.loc, 23, 31)]
    )


@pytest.mark.parametrize(
    ("x", "z", "warns"),
    [(8800, 1200, "12 %"), (9000, 1000, "10 %"), (9200, 800, None)],
    ids=["12 percent", "exactly 10 percent", "8 percent"],
)
def test_ten_percent_of_sales_without_a_recipe_says_the_margin_is_not_reliable(
    w: World, x: int, z: int, warns: str | None
) -> None:
    s = Sales(w)
    # a gross of 1.16 x the net without IVA: X has a recipe and Z has none
    s.order(
        w.loc,
        5,
        [{"dish": "X", "gross": round(x * 1.16)}, {"dish": "Z", "gross": round(z * 1.16)}],
        [{"method": "cash", "amount": round((x + z) * 1.16)}],
    )
    total = get(w, location_id=str(w.loc)).json()["total"]
    assert total["lines"]["net_sales"] == x + z
    assert Decimal(total["quality"]["sales_without_recipe_pct"]) == Decimal(z * 100) / Decimal(
        x + z
    )  # 12, 10 and 8 exactly
    unreliable = [
        m for m in total["quality"]["missing_es"] if m.startswith("Margen poco confiable")
    ]
    assert unreliable == (
        [f"Margen poco confiable: {warns} de las ventas no tiene receta"] if warns else []
    )


def test_no_sales_is_zero_percent_and_no_margin_and_a_wild_margin_is_left_out(w: World) -> None:
    total = get(w, location_id=str(w.loc)).json()["total"]
    assert total["lines"]["net_sales"] == 0 and total["lines"]["net_margin_pct"] is None
    assert total["quality"]["sales_without_recipe_pct"] == "0" and total["quality"][
        "missing_es"
    ] == ["Falta la nómina del 1 al 31 de marzo"]
    # 100 of sales and a 50000 expense: -49900 %, more than the contract's percent can say: no margin
    s = Sales(w)
    s.order(w.loc, 5, [{"dish": "X", "gross": 116}])
    w.admin.execute("insert into public.expense (tenant_id, location_id, category_id, amount, business_date) values (%s, %s, %s, 50000, %s)",
                    (w.mine.tenant, w.loc, w.cat("Otros"), d(5)))  # fmt: skip
    wild = get(w, location_id=str(w.loc)).json()["total"]["lines"]
    assert (wild["net_sales"], wild["net_profit"], wild["net_margin_pct"]) == (100, -49900, None)


def test_closed_weekdays_are_not_missing_payroll_and_a_holiday_is(w: World) -> None:
    w.admin.execute(
        "update public.location set closed_weekdays = '{1}' where id = %s", (w.loc,)
    )  # closed on Mondays
    _payroll(w, w.loc, 10, 16, 600000)
    missing = get(w, location_id=str(w.loc)).json()["total"]["quality"]["missing_es"]
    # Mondays (2, 9, 16, 23, 30) are closed: the run 1..9 skips the 2nd and 9th, the next one skips the 23rd and 30th; the 10th-16th has pay
    assert missing == [
        "Falta la nómina del 1 al 8 de marzo",
        "Falta la nómina del 17 al 31 de marzo",
    ]


def test_a_range_is_checked_to_366_days(w: World) -> None:
    assert get(w, start="2026-03-05", end="2026-03-04").status_code == 422
    assert (
        get(w, start="2096-01-01", end="2096-12-31").status_code == 200
    )  # 2096 is a leap year: 366 days
    r = get(w, start="2096-01-01", end="2097-01-01")  # 367
    assert (r.status_code, r.json()["error"]["code"]) == (422, "validation_error"), r.text
    assert get(w, granularity="year").status_code == 422
    assert (
        w.api.get(URL, params={"start": "2026-03-01"}, headers=w.as_(w.mine)).status_code == 422
    )  # no end


def test_a_location_outside_the_caller_or_another_tenants_is_404_and_a_scoped_member_sums_only_its_own(
    w: World,
) -> None:
    s = Sales(w)
    month_b(w, s)
    foreign = uuid4()
    w.admin.execute(
        "insert into public.location (id, tenant_id, name, timezone) values (%s, %s, 'Ajena', 'America/Mexico_City')",
        (foreign, w.other.tenant),
    )
    for loc in (foreign, uuid4()):
        r = get(w, location_id=str(loc))
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), r.text
    sub = w.member("admin", locations=[w.loc])
    assert get(w, sub, location_id=str(w.loc2)).status_code == 404
    mine = get(w, sub).json()
    assert (
        mine["location_id"] is None and mine["total"]["lines"]["net_sales"] == 0
    )  # B's sale is not its
    assert get(w, w.mine, location_id=str(w.loc2)).json()["total"]["lines"]["net_sales"] == 10000
    # another tenant's owner asks for the month and gets none of ours
    assert get(w, w.other).json()["total"]["lines"]["net_sales"] == 0


def test_a_waiter_a_manager_a_cashier_kitchen_and_a_pin_session_get_403(
    w: World, pins: Pins
) -> None:
    for role in ("waiter", "manager", "cashier", "kitchen"):
        r = get(w, w.member(role))
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), (role, r.text)
    pin = pins.staff_token(pins.session())
    r = pins.api.get(URL, params=MONTH, headers=auth(pin))
    assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), r.text


def test_the_margin_is_judged_rounded_so_it_never_reaches_the_contract_past_999_9999(
    w: World,
) -> None:
    # net sales 2,000,000 (a gross of 2,320,000) and one expense of 21,999,999: net_profit -19,999,999, a margin of -999.99995 that
    # ROUNDS to -1000.0000, which the contract's Pct cannot hold: no margin, and a 200 (it was a 500)
    s = Sales(w)
    s.order(w.loc, 5, [{"dish": "X", "gross": 2_320_000}])
    big = w.admin.execute(
        "insert into public.expense (tenant_id, location_id, category_id, amount, business_date) values (%s, %s, %s, %s, %s) returning id",
        (w.mine.tenant, w.loc, w.cat("Otros"), 21_999_999, d(5)),
    ).fetchone()
    assert big is not None
    r = get(w, location_id=str(w.loc))
    assert r.status_code == 200, r.text
    lines = r.json()["total"]["lines"]
    assert (lines["net_sales"], lines["net_profit"], lines["net_margin_pct"]) == (
        2_000_000,
        -19_999_999,
        None,
    )
    # one centavo less and it is -999.99990 -> -999.9999, which fits and is said
    w.admin.execute("delete from public.expense where id = %s", (big[0],))
    w.admin.execute(
        "insert into public.expense (tenant_id, location_id, category_id, amount, business_date) values (%s, %s, %s, %s, %s)",
        (w.mine.tenant, w.loc, w.cat("Otros"), 21_999_998, d(5)),
    )
    lines = get(w, location_id=str(w.loc)).json()["total"]["lines"]
    assert (lines["net_profit"], lines["net_margin_pct"]) == (-19_999_998, "-999.9999")


def test_missing_payroll_names_each_location_and_a_location_with_pay_is_not_blamed(
    w: World,
) -> None:
    month_a(w)  # A has pay for the 2nd-8th and the 16th-22nd
    s = Sales(w)
    month_b(w, s)  # B has none
    both = get(w).json()["total"]["quality"]["missing_es"]
    assert both[:4] == missing_sentences(
        w, [(w.loc, 1, 1), (w.loc2, 1, 31), (w.loc, 9, 15), (w.loc, 23, 31)]
    )
    only_b = get(w, location_id=str(w.loc2)).json()["total"]["quality"]["missing_es"]
    assert only_b[0] == "Falta la nómina del 1 al 31 de marzo"  # one location: the plain sentence
    # B gets pay for the whole month: only A is named
    _payroll(w, w.loc2, 1, 31, 100000)
    both = get(w).json()["total"]["quality"]["missing_es"]
    assert both[:3] == missing_sentences(w, [(w.loc, 1, 1), (w.loc, 9, 15), (w.loc, 23, 31)])


def test_missing_payroll_stops_at_each_locations_business_today(w: World) -> None:
    row = w.admin.execute("select app.menu_business_day(%s, %s)", (w.mine.tenant, w.loc)).fetchone()
    assert row is not None
    today = row[0]
    first, last = (
        date(today.year, today.month, 1),
        date(today.year, today.month, calendar.monthrange(today.year, today.month)[1]),
    )
    r = get(w, location_id=str(w.loc), start=str(first), end=str(last))
    assert r.status_code == 200, r.text
    month = ES_MONTHS[today.month - 1]
    expected = (
        f"Falta la nómina del 1 de {month}"
        if today.day == 1
        else f"Falta la nómina del 1 al {today.day} de {month}"
    )
    assert r.json()["total"]["quality"]["missing_es"] == [
        expected
    ]  # the days after today are not missing
    # a range that starts after today has nothing missing
    tomorrow = today + timedelta(days=1)
    r = get(w, location_id=str(w.loc), start=str(tomorrow), end=str(tomorrow + timedelta(days=5)))
    assert r.json()["total"]["quality"]["missing_es"] == []


def test_an_open_order_counts_nothing_until_it_closes_and_a_held_one_is_left_out(w: World) -> None:
    s = Sales(w)
    # open: a line (11600, 10000 w/o IVA), its stock movement (3 x 10 = 3000) and a card payment already taken
    o = s.order(
        w.loc,
        5,
        [{"dish": "X", "gross": 11600}],
        [{"method": "card", "amount": 11600, "tip": 500}],
        status="open",
    )
    s.move(w.loc, "sale", 5, 3, 10, line=o["line0"])
    # held: a closed order whose facts are kept back (a flagged change), its stock moved and paid by card
    h = s.order(
        w.loc,
        5,
        [{"dish": "Y", "gross": 23200}],
        [{"method": "card", "amount": 23200}],
        facts=False,
    )
    s.move(w.loc, "sale", 5, 3, 15, line=h["line0"])
    day = get(w, location_id=str(w.loc), granularity="day").json()["periods"][4]["lines"]
    assert (day["net_sales"], day["cost_of_goods"], day["card_fees"], day["tips"]) == (0, 0, 0, 0)
    # it closes: the sale, its cost, the card fee (11600 + 500 = 12100 x 0.0406 = 491.26 -> 491) and the tip count, on the order's day
    s.close(o["order"])
    day = get(w, location_id=str(w.loc), granularity="day").json()["periods"][4]["lines"]
    assert (day["net_sales"], day["cost_of_goods"], day["tips"]) == (10000, 3000, 500)
    assert day["card_fees"] == round(
        Decimal(12100) * FEE_PCT / 100 * Decimal("1.16")
    )  # the held order's 23200 still counts for nothing


def test_a_day_of_imported_soft_restaurant_sales_shows_its_sales_and_says_it_has_no_cost_or_fees(
    w: World,
) -> None:
    t, loc = w.mine.tenant, w.loc
    src = w.admin.execute(
        "insert into public.source (tenant_id, kind) values (%s, 'sr_report') returning id", (t,)
    ).fetchone()
    assert src is not None
    # 10th, 11th and 12th (Tue-Thu): the 10th and 11th come from the import, the 12th from the POS
    s = Sales(w)
    for day in (10, 11):
        batch = w.admin.execute(
            "insert into public.import_batch (tenant_id, source_id, location_id, parser, slice_key, status) values (%s, %s, %s, 'sr_report@v1', %s, 'applied') returning id",
            (t, src[0], loc, f"sr:{day}"),
        ).fetchone()
        assert batch is not None
        # the SR day: 11600 with IVA (10000 without), as the file says it, with the dish's own row
        w.admin.execute(
            "insert into public.daily_sales_agg (tenant_id, location_id, source_id, batch_id, business_date, net_sales, tickets, discounts) values (%s, %s, %s, %s, %s, 11600, 3, 0)",
            (t, loc, src[0], batch[0], d(day)),
        )
        w.admin.execute(
            "insert into public.item_sales_agg (tenant_id, location_id, source_id, batch_id, period_from, period_to, menu_item_id, units, gross, net) values (%s, %s, %s, %s, %s, %s, %s, 2, 11600, 11600)",
            (t, loc, src[0], batch[0], d(day), d(day), s.items["X"]),
        )
    s.order(loc, 12, [{"dish": "X", "gross": 11600}], [{"method": "card", "amount": 11600}])
    r = get(w, location_id=str(w.loc), granularity="day")
    days = {p["start"]: p["lines"] for p in r.json()["periods"]}
    assert (days[d(10)]["net_sales"], days[d(10)]["cost_of_goods"], days[d(10)]["card_fees"]) == (
        10000,
        0,
        0,
    )
    assert (days[d(11)]["net_sales"], days[d(12)]["net_sales"]) == (10000, 10000)
    assert days[d(12)]["card_fees"] > 0  # a POS day has its fees
    total = get(w, location_id=str(w.loc)).json()["total"]
    assert total["lines"]["net_sales"] == 30000
    assert (
        "Sin costo de lo vendido ni comisiones del 10 al 11 de marzo (ventas importadas de Soft Restaurant)"
        in total["quality"]["missing_es"]
    )


def sr_day(
    s: Sales, day: int, *, agg: tuple[int, int | None] | None = None, items: int | None = None
) -> None:
    """Imported Soft Restaurant sales of a day: the daily aggregate (net_sales with IVA, the file's tax or None) and/or a dish row of `items` with IVA."""
    w, t, loc = s.w, s.w.mine.tenant, s.w.loc
    src = w.admin.execute(
        "select id from public.source where tenant_id = %s and kind = 'sr_report'", (t,)
    ).fetchone()
    if src is None:
        src = w.admin.execute(
            "insert into public.source (tenant_id, kind) values (%s, 'sr_report') returning id",
            (t,),
        ).fetchone()
    assert src is not None
    batch = w.admin.execute(
        "insert into public.import_batch (tenant_id, source_id, location_id, parser, slice_key, status) values (%s, %s, %s, 'sr_report@v1', %s, 'applied') returning id",
        (t, src[0], loc, f"sr:{day}"),
    ).fetchone()
    assert batch is not None
    if agg is not None:
        w.admin.execute(
            "insert into public.daily_sales_agg (tenant_id, location_id, source_id, batch_id, business_date, net_sales, tax, tickets) values (%s, %s, %s, %s, %s, %s, %s, 3)",
            (t, loc, src[0], batch[0], d(day), agg[0], agg[1]),
        )
    if items is not None:
        w.admin.execute(
            "insert into public.item_sales_agg (tenant_id, location_id, source_id, batch_id, period_from, period_to, menu_item_id, units, gross, net) values (%s, %s, %s, %s, %s, %s, %s, 2, %s, %s)",
            (t, loc, src[0], batch[0], d(day), d(day), s.items["X"], items, items),
        )


def test_a_day_with_only_dish_rows_counts_its_sales_and_says_it_is_imported(w: World) -> None:
    # a "products sold" upload with no "sales by day": 108000 with IVA -> 108000 / 1.16 = 93103.45 -> 93103
    s = Sales(w)
    sr_day(s, 10, items=108_000)
    day = get(w, location_id=str(w.loc), granularity="day").json()["periods"][9]["lines"]
    assert (day["net_sales"], day["cost_of_goods"], day["card_fees"]) == (93103, 0, 0)
    total = get(w, location_id=str(w.loc)).json()["total"]
    assert (
        "Sin costo de lo vendido ni comisiones del 10 de marzo (ventas importadas de Soft Restaurant)"
        in total["quality"]["missing_es"]
    )


def test_an_sr_aggregate_day_uses_the_iva_of_its_own_file(w: World) -> None:
    s = Sales(w)
    sr_day(
        s, 10, agg=(11_600, 1_700), items=11_600
    )  # the file says 1700 of IVA (a mix of rates): 9900, not 10000
    sr_day(
        s, 11, agg=(11_600, None), items=11_600
    )  # the file says none: the tenant's 16 % -> 10000
    days = get(w, location_id=str(w.loc), granularity="day").json()["periods"]
    assert (days[9]["lines"]["net_sales"], days[10]["lines"]["net_sales"]) == (9900, 10000)


def test_a_border_tenant_takes_the_iva_out_at_its_own_rate(w: World) -> None:
    w.admin.execute(
        'update public.tenant set settings = settings || \'{"default_tax_rate": "0.08"}\' where id = %s',
        (w.mine.tenant,),
    )
    s = Sales(w, rate="0.08")
    # a closed POS order of 10800 with 8 % IVA inside: 10000 (it was 9310 at 16 %)
    s.order(w.loc, 5, [{"dish": "Z", "gross": 10_800}], [{"method": "cash", "amount": 10_800}])
    # a dish-only SR day of 10800 and an aggregate day with no tax of the file: the tenant's 8 %
    sr_day(s, 6, items=10_800)
    sr_day(s, 7, agg=(10_800, None))
    days = get(w, location_id=str(w.loc), granularity="day").json()["periods"]
    assert [days[n]["lines"]["net_sales"] for n in (4, 5, 6)] == [10000, 10000, 10000]
    total = get(w, location_id=str(w.loc)).json()["total"]
    assert (
        total["quality"]["sales_without_recipe_pct"] == "33.3333"
    )  # Z has no recipe: 10000 of the 30000


def test_the_days_being_recounted_stay_in_the_figures_and_the_statement_says_so(w: World) -> None:
    s = Sales(w)
    s.order(w.loc, 5, [{"dish": "X", "gross": 11_600}], [{"method": "cash", "amount": 11_600}])
    s.order(w.loc, 7, [{"dish": "X", "gross": 11_600}], [{"method": "cash", "amount": 11_600}])
    w.admin.execute(
        "insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date) values (%s, %s, %s, %s)",
        (w.mine.tenant, w.loc, d(5), d(7)),
    )
    total = get(w, location_id=str(w.loc)).json()["total"]
    assert total["lines"]["net_sales"] == 20000  # the days count
    assert (
        "Estoy recalculando las ventas del 5 al 7 de marzo por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar."
        in total["quality"]["missing_es"]
    )


def test_a_statement_past_the_time_cap_is_a_503_to_try_again(
    w: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    from mermia_api.v1 import finance

    monkeypatch.setattr(finance, "STATEMENT_TIMEOUT", "1ms")
    r = get(w, location_id=str(w.loc))
    assert (r.status_code, r.json()["error"]["code"], r.headers["Retry-After"]) == (
        503,
        "unavailable",
        str(finance.RETRY_AFTER),
    ), r.text


def test_an_imported_tax_larger_than_the_sale_is_not_believed_and_the_tenants_rate_is_used(
    w: World,
) -> None:
    s = Sales(w)
    sr_day(
        s, 10, agg=(1_000, 1_600)
    )  # a tax of 1600 on a sale of 1000 would make -600: 1000 / 1.16 = 862.07 -> 862
    sr_day(s, 11, agg=(1_000, 0))  # a tax of 0 is possible (a day at 0 %): the file's word
    # an imported ticket day with a tax above its total: the same
    t, loc = w.mine.tenant, w.loc
    src = w.admin.execute(
        "select id from public.source where tenant_id = %s and kind = 'sr_report'", (t,)
    ).fetchone()
    assert src is not None
    batch = w.admin.execute(
        "insert into public.import_batch (tenant_id, source_id, location_id, parser, slice_key, status) values (%s, %s, %s, 'sr_report@v1', 'sr:t12', 'applied') returning id",
        (t, src[0], loc),
    ).fetchone()
    assert batch is not None
    w.admin.execute(
        "insert into public.sale_ticket (tenant_id, location_id, source_id, external_id, batch_id, business_date, subtotal, discount, tax, tip, total, status) values (%s, %s, %s, 'T1', %s, %s, 1000, 0, 1600, 0, 1000, 'paid')",
        (t, loc, src[0], batch[0], d(12)),
    )
    r = get(w, location_id=str(w.loc), granularity="day")
    assert r.status_code == 200, r.text
    days = r.json()["periods"]
    assert [days[n]["lines"]["net_sales"] for n in (9, 10, 11)] == [862, 1000, 862]


def test_a_day_with_negative_sales_counts_as_zero_and_says_to_check_the_import(w: World) -> None:
    s = Sales(w)
    sr_day(s, 10, agg=(-500, None))
    sr_day(s, 11, agg=(-300, None))
    r = get(w, location_id=str(w.loc), granularity="day")
    assert r.status_code == 200, r.text
    assert [p["lines"]["net_sales"] for p in r.json()["periods"][9:11]] == [0, 0]
    sentences = get(w, location_id=str(w.loc)).json()["total"]["quality"]["missing_es"]
    assert "Ventas negativas del 10 al 11 de marzo: revisa la importación" in sentences
    only = get(w, location_id=str(w.loc), start=d(10), end=d(10)).json()["total"]["quality"][
        "missing_es"
    ]
    assert "Ventas negativas el 10 de marzo: revisa la importación" in only
