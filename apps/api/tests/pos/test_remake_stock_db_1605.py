"""TM-1605: a remade dish ("Rehacer", a `line_remade` event) takes its ingredients from stock again,
as waste, once per event (`app.deplete_sales`, migration 20261227180000). A remake is pushed the way
a tablet does, the depletion job runs, and the books are read through the back office's routes.

The dish is the one of `test_depletion_db`: one taco with its extra takes 130 g of A at $0.02 (260
centavos) and 10 g of B, which has no cost. Two tacos: 260 g, 520 centavos, 20 g.
"""

import datetime as dt
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import OWNER, Pairing, pairing
from push_rig import T0, at
from sales_rig import edited, on, paid_order
from test_depletion_db import Kitchen, kitchen  # noqa: F401  (the fixture)

from mermia_api import depletion
from tamal_contracts import pos as p
from tamal_pos_core.remakes import remake_totals

pytestmark = pytest.mark.db


@dataclass
class Books:
    k: Kitchen
    office: Pairing

    def get(self, path: str, **params: Any) -> Any:
        got = self.office.api.get(
            path,
            params={"location_id": str(self.k.rig.here), **params},
            headers=self.office.bearer(OWNER),
        )
        assert got.status_code == 200, got.text
        return got.json()

    def on_hand(self) -> tuple[object, object]:
        """Of A and of B, as Inventario shows them."""
        items: dict[str, Decimal] = {}
        cursor = None
        while True:
            page = self.get(
                "/v1/inventory/stock", limit=200, **({"cursor": cursor} if cursor else {})
            )
            items |= {x["ingredient_id"]: Decimal(x["on_hand"]) for x in page["items"]}
            cursor = page["next_cursor"]
            if cursor is None:
                break
        zero = Decimal(0)
        return items.get(str(self.k.a), zero), items.get(str(self.k.b), zero)

    def moves(self) -> list[tuple[str, object, int | None, str]]:
        """A's ledger: kind, quantity, value and business day."""
        page = self.get("/v1/inventory/movements", ingredient_id=str(self.k.a))
        return [
            (m["kind"], Decimal(m["qty_delta"]), m["value"], m["business_date"])
            for m in page["items"]
        ]

    def entries(self, day: dt.date) -> list[dict[str, Any]]:
        """The remakes' waste of a day (the seed has none from the POS)."""
        page = self.get("/v1/inventory/waste", start=str(day), end=str(day))
        return [w for w in page["items"] if w["source"] == "pos"]

    def money(self, day: dt.date) -> tuple[int, int, int]:
        """The day's sales cost and waste in the income statement, and Dinero perdido's waste."""
        days = {"start": str(day), "end": str(day)}
        lines = self.get("/v1/finance/income-statement", **days)["total"]["lines"]
        lost = self.get("/v1/reports/losses", **days)
        return lines["cost_of_goods"], lines["waste_value"], lost["waste"]["value"]

    # What a tablet writes ----------------------------------------------------------------------

    def remake(
        self,
        order: p.Order,
        *,
        when: dt.datetime | None = None,
        line_id: str | None = None,
        reason: str | None = "cliente",
        device: UUID | None = None,
        **changes: Any,
    ) -> UUID:
        """ "Rehacer" on the order's first dish: the event, added to the order as `order` has it."""
        when = when or at(8)
        event = p.OrderEvent(
            id=uuid4(),
            kind=p.OrderEventKind.line_remade,
            at=when,
            by=order.opened_by,
            device_id=device or self.k.tablet,
            note="Sin cebolla",
            reason_code=reason,
            data={"line_id": line_id or str(order.lines[0].id), "station_id": str(uuid4())},
        )
        self.push(order, events=[*order.events, event], updated_at=when, device=device, **changes)
        return event.id

    def push(self, order: p.Order, *, device: UUID | None = None, **changes: Any) -> None:
        self.k.rig.push(device or self.k.tablet, orders=[edited(order, **changes)])

    def corte(self, *orders: p.Order) -> int:
        """The remakes the corte counts of what the server holds."""
        held = [self.k.rig.stored(o.id) for o in orders]
        return remake_totals([o for o in held if o is not None])[0]


@pytest.fixture
def b(kitchen: Kitchen) -> Iterator[Books]:  # noqa: F811
    with pairing(kitchen.rig.db_url) as office:
        yield Books(kitchen, office)


def _age_line(b: Books, order: p.Order) -> None:
    """The server has not touched the order's first dish for a month."""
    with psycopg.connect(b.k.rig.db_url, autocommit=True) as a:
        a.execute("set session_replication_role = replica")
        a.execute(
            "update public.pos_order_line set updated_at = now() - interval '30 days'"
            " where id = %s",
            (order.lines[0].id,),
        )


def _voided(
    order: p.Order, by: UUID, *, prepared: bool, reason: str = "equivocado"
) -> list[p.OrderLine]:
    void = p.LineVoid(at=at(9), by=by, reason_code=reason, was_prepared=prepared)
    return [order.lines[0].model_copy(update={"void": void})]


@pytest.mark.parametrize("sale_first", [True, False])
def test_a_remake_takes_its_recipe_again_as_waste_once(b: Books, sale_first: bool) -> None:
    order = b.k.sold()
    if sale_first:
        b.k.run()
        assert b.on_hand() == (-260, -20)
    event = b.remake(order)
    out = b.k.run()
    assert (out["sold"], out["remade"], out["failed_ids"]) == (int(not sale_first), 1, [])
    assert b.on_hand() == (-520, -40)
    day = str(T0.date())
    assert sorted(b.moves()) == [("sale", -260, -520, day), ("waste", -260, -520, day)]
    (entry,) = b.entries(T0.date())
    assert entry["id"] == str(event) and entry["subject_id"] == str(b.k.rig.item)
    assert (entry["qty"], entry["value"], entry["reason_code"], entry["note"]) == (
        "2", 520, "cliente", "Sin cebolla")  # fmt: skip
    assert dt.datetime.fromisoformat(entry["occurred_at"]) == at(8)

    again = b.k.rig.stored(order.id)
    assert again is not None
    b.push(again)  # the same event again, and the job again
    assert b.k.run()["remade"] == 0
    assert b.on_hand() == (-520, -40)


def test_each_remake_of_a_dish_counts_on_its_own_day(b: Books) -> None:
    """The second one is made after midnight and past the cutoff: that day's waste."""
    order = b.k.sold()
    b.remake(order)
    held = b.k.rig.stored(order.id)
    assert held is not None
    b.remake(held, when=at(24 * 60), reason=None)
    assert b.k.run()["remade"] == 2
    assert b.on_hand() == (-780, -60)
    today, tomorrow = T0.date(), T0.date() + dt.timedelta(days=1)
    assert [(w["qty"], w["value"]) for w in b.entries(today)] == [("2", 520)]
    assert [(w["value"], w["reason_code"]) for w in b.entries(tomorrow)] == [(520, "rehecho")]
    assert b.corte(order) == 2


@pytest.mark.usefixtures("sales_day")
def test_its_cost_is_once_in_the_waste_and_never_in_the_sales_cost(b: Books) -> None:
    """Two tacos without the extra: 200 g of A, $4.00. Sold and paid, then made again: the sale
    costs $4.00 and the remake is $4.00 of waste, in the statement and in Dinero perdido."""
    rig, day = b.k.rig, dt.date(2027, 3, 1)
    before = b.money(day)
    paid = paid_order(rig, b.k.tablet, rig.person("cashier"), on(day, 13), 2800, qty="2")
    sent = paid.opened_at + dt.timedelta(minutes=1)
    order = edited(paid, lines=[paid.lines[0].model_copy(update={"sent_at": sent})])
    rig.sent_on_order_day = True
    b.push(order)
    b.k.run()
    assert [x - y for x, y in zip(b.money(day), before, strict=True)] == [400, 0, 0]
    b.remake(order, when=order.updated_at + dt.timedelta(minutes=5))
    b.k.run()
    assert [x - y for x, y in zip(b.money(day), before, strict=True)] == [400, 400, 400]
    b.k.run()
    assert [x - y for x, y in zip(b.money(day), before, strict=True)] == [400, 400, 400]


@pytest.mark.parametrize("prepared", [True, False])
@pytest.mark.parametrize("arrives", ["remake_wasted_first", "remake_then_void", "void_then_remake"])
def test_a_dish_taken_off_counts_as_its_void_only(b: Books, prepared: bool, arrives: str) -> None:
    """As on the corte, whichever tablet's push comes first."""
    order = b.k.sold()
    other = b.k.rig.device()
    gone = _voided(order, b.k.waiter, prepared=prepared)
    if arrives == "void_then_remake":
        b.push(order, lines=gone, updated_at=at(9), device=other)
        b.k.run()
        b.remake(order)
    else:
        b.remake(order)
        if arrives == "remake_wasted_first":
            assert b.k.run()["remade"] == 1
            assert b.on_hand() == (-520, -40)
        b.push(order, lines=gone, updated_at=at(9), device=other)
    out = b.k.run()
    assert out["unwasted"] == int(arrives == "remake_wasted_first") and out["failed_ids"] == []
    assert b.on_hand() == ((-260, -20) if prepared else (0, 0))
    assert b.entries(T0.date()) == [] and b.corte(order) == 0
    waste = sum(m[2] or 0 for m in b.moves() if m[0] == "waste")
    assert waste == (-520 if prepared else 0)
    settled = b.k.run()
    assert (settled["remade"], settled["unwasted"], settled["wasted"]) == (0, 0, 0)


def test_a_cancelled_order_keeps_its_remake(b: Books) -> None:
    """A cancel leaves the dishes on the order as they were: the food was used, and the corte
    counts the remake."""
    order = b.k.sold()
    b.remake(order)
    held = b.k.rig.stored(order.id)
    assert held is not None
    b.push(held, status=p.OrderStatus.cancelled, cancelled_at=at(12), updated_at=at(12))
    stored = b.k.rig.stored(order.id)
    assert stored is not None and stored.status is p.OrderStatus.cancelled
    b.k.run()
    assert b.on_hand() == (-520, -40)
    assert len(b.entries(T0.date())) == b.corte(order) == 1


def test_a_table_merged_after_a_remake_leaves_the_dish_once(b: Books) -> None:
    """The merge voids the dish and copies it onto the other order; the remake names the voided one,
    so neither the corte nor the stock counts it."""
    order = b.k.sold()
    b.remake(order)
    b.k.run()
    held = b.k.rig.stored(order.id)
    assert held is not None
    rig, check, merge = b.k.rig, uuid4(), at(10)

    def event(kind: p.OrderEventKind) -> p.OrderEvent:
        return p.OrderEvent(id=uuid4(), kind=kind, at=merge, by=b.k.waiter, device_id=b.k.tablet)

    copy = order.lines[0].model_copy(update={"id": uuid4(), "check_id": check, "created_at": merge})
    into = rig.order(b.k.tablet, b.k.waiter, [copy], check=check, t=10,
                     events=[event(p.OrderEventKind.merged_in)])  # fmt: skip
    away = edited(held, lines=_voided(held, b.k.waiter, prepared=False, reason="union_de_mesas"),
                  merged_into_order_id=into.id, updated_at=merge,
                  events=[*held.events, event(p.OrderEventKind.merged_out)])  # fmt: skip
    rig.push(b.k.tablet, orders=[into, away])
    out = b.k.run()
    assert (out["sold"], out["returned"], out["unwasted"]) == (1, 1, 1)
    assert b.on_hand() == (-260, -20)
    assert b.corte(order, into) == 0 and b.entries(T0.date()) == []


@pytest.mark.parametrize(
    ("names", "counts"),
    [("upper", 1), ("no_dashes", 0), ("another_orders", 0), ("not_sent", 0), ("not_an_id", 0)],
)
def test_the_stock_takes_the_remakes_the_corte_counts(b: Books, names: str, counts: int) -> None:
    order = b.k.sold(sent=names != "not_sent")
    line = str(order.lines[0].id)
    named = {
        "upper": line.upper(),
        "no_dashes": line.replace("-", ""),
        "another_orders": str(b.k.sold().lines[0].id),
        "not_sent": line,
        "not_an_id": "la gringa",
    }[names]
    b.remake(order, line_id=named)
    out = b.k.run()
    assert out["remade"] == counts and out["failed_ids"] == []
    assert len(b.entries(T0.date())) == b.corte(order) == counts


def test_a_dish_with_no_recipe_wastes_nothing(b: Books) -> None:
    order = b.k.sold(item=b.k.bare)
    b.remake(order)
    out = b.k.run()
    assert (out["remade"], out["failed_ids"], out["no_recipe"]) == (0, [], 1)
    assert b.entries(T0.date()) == [] and b.on_hand() == (0, 0)


def test_a_recipe_that_cannot_be_worked_out_parks_the_remake(b: Books) -> None:
    """The sale was taken; then an ingredient lost its yield. The remake is stored, parked with its
    reason, and taken once the recipe is mended and the hour has passed."""
    order = b.k.sold()
    b.k.run()
    broken = "update public.recipe_line set yield_override_pct = %s where ingredient_id = %s"
    b.k.admin(broken, 0, b.k.a)
    b.remake(order)
    assert b.corte(order) == 1
    line = order.lines[0].id
    out = b.k.run()
    assert (out["remade"], out["failed_ids"], out["parked"]) == (0, [str(line)], 1)
    assert b.on_hand() == (-260, -20) and b.entries(T0.date()) == []
    assert b.k.run()["failed_ids"] == []  # it waits its hour
    b.k.admin(broken, None, b.k.a)
    b.k.admin(
        "update public.sale_depletion_failure set failed_at = now() - interval '2 hours'"
        " where line_id = %s",
        line,
    )
    assert b.k.run()["remade"] == 1
    assert b.on_hand() == (-520, -40)
    assert (
        b.k.rig.count("select count(*) from public.sale_depletion_failure where line_id = %s", line)
        == 0
    )


def test_a_remake_of_an_old_sale_that_fails_waits_its_hour_too(b: Books) -> None:
    """The line left the window, its remake did not: the marker stays, or the job would try again
    on every run."""
    order = b.k.sold()
    b.k.run()
    b.k.admin(
        "update public.recipe_line set yield_override_pct = 0 where ingredient_id = %s", b.k.a
    )
    b.remake(order)
    _age_line(b, order)
    line = str(order.lines[0].id)
    out = b.k.run()
    assert (out["failed_ids"], out["parked"]) == ([line], 1)
    assert b.k.run()["failed_ids"] == []


def test_the_job_looks_at_when_the_remake_was_stored(b: Books) -> None:
    """A remake stored before the window (the 7 days before the migration's first run) is left as
    it is; one stored now counts, even on a dish the server has not touched for a month."""
    order = b.k.sold()
    b.k.run()
    _age_line(b, order)
    b.remake(order)
    assert b.k.run(since=b.k.since + dt.timedelta(hours=1))["remade"] == 0
    out = depletion.run_job(b.k.rig.db_url, tenant=b.k.rig.tenant, since=b.k.since)
    assert out is not None and out["remade"] == 1


def test_a_price_taken_back_leaves_the_remake_the_cost_of_its_own_day(b: Books) -> None:
    """The tablet was offline: the remake of 3 December is written down today, after a price of the
    10th. Taking back the price it used leaves it the one before, not the later one."""
    price = (
        "insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net,"
        " effective_from, source, source_ref) values (%s, %s, %s, %s, 'manual', %s)"
    )
    order = b.k.sold()
    b.k.run()
    b.k.admin(price, b.k.rig.tenant, b.k.a, 20, "2026-12-02", "wrong")
    b.k.admin(price, b.k.rig.tenant, b.k.a, 5, "2026-12-10", "later")
    b.remake(order)
    b.k.run()
    assert [w["value"] for w in b.entries(T0.date())] == [520_000]
    b.k.admin("delete from public.ingredient_price where source_ref = 'wrong'")
    assert [w["value"] for w in b.entries(T0.date())] == [520]
    assert [m[2] for m in b.moves() if m[0] == "waste"] == [-520]


def test_the_back_office_does_not_undo_a_remakes_waste(b: Books) -> None:
    order = b.k.sold()
    event = b.remake(order)
    b.k.run()
    got = b.office.api.delete(f"/v1/inventory/waste/{event}", headers=b.office.bearer(OWNER))
    assert got.status_code == 409 and "rehecho" in got.text
    assert b.on_hand() == (-520, -40)
