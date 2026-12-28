"""TM-1687: the back office's sales are net of dish refunds, on the day each was refunded.

A tablet pushes a closed bill and later a `dish_refunded` event; the ERP routes are then read as
the owner. Every bill is `test_dish_refund_db_1679._bill`: 2 Cokes at $30 and 2 quesadillas at $48
($156 with IVA; both lines are the rig's one dish). Without IVA, by hand: the Cokes 6000 / 1.16 =
5172, the quesadillas 9600 / 1.16 = 8276, the bill 13448. One Coke is 3000 / 1.16 = 2586, one
quesadilla 4800 / 1.16 = 4138."""

import datetime as dt
import json
from collections.abc import Iterator
from contextlib import contextmanager
from decimal import Decimal as D
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, OWNER, POLANCO
from psycopg.types.json import Jsonb
from push_rig import Rig, at, open_price, verifier_key
from sales_rig import admin, audited, edited, gap, held_seq
from shift_rig import a_shift, restaurant
from test_dish_refund_db_1679 import _bill, _refund

from mermia_api.pos import reproject_job, sales_approvals, sales_facts, sales_reproject
from mermia_contracts.rpc import RpcEnvelope, SalesBreakdownData
from tamal_contracts import pin
from tamal_contracts import pos as p

pytestmark = pytest.mark.db

THU, SAT, MON = "2026-12-03", "2026-12-05", "2026-12-07"
MIGRATION = Path(__file__).parents[4] / "supabase/migrations/20261229010000_sales_dish_refunds.sql"
DAY = 24 * 60.0
"""Minutes: `at(4 * DAY)` is Monday 7 at 14:00 (`push_rig.T0` is Thursday 3 at 14:00)."""


class Shop:
    """The seed's restaurant selling with Tamal from November 1st, with nothing sold yet."""

    def __init__(self, rig: Rig, qr: Any) -> None:
        self.rig, self.qr = rig, qr
        self.tablet = rig.device(CENTRO)
        self.cashier, self.manager = rig.person("cashier"), rig.person("manager")
        self.shift = a_shift(self.tablet, CENTRO, self.cashier, closed=False)
        self.push(None, 0, shifts=(self.shift,))

    def push(
        self, order: p.Order | None, t: float, *, tablet: UUID | None = None,
        shifts: tuple[p.Shift, ...] = (),
    ) -> None:  # fmt: skip
        """`order` from the tablet at minute `t`, behind the PINs typed on it that day."""
        device = tablet or self.tablet
        who = [self.rig.session(device, x, at(t - 5)) for x in (self.cashier, self.manager)]
        orders = [] if order is None else [order]
        answer = self.rig.push(device, orders=orders, shifts=shifts, sessions=who, sent=at(t + 30))
        assert all(r.code is None for r in answer.results), answer

    def sell(self, t: float = 0, *, coke: UUID | None = None) -> p.Order:
        """`coke`: another dish of the menu for the Cokes' line."""
        bill = _bill(
            self.rig, self.tablet, self.cashier, self.shift.id, t, opened_at=at(t),
            business_date=at(t).date(), guests=2,
        )  # fmt: skip
        if coke is not None:
            lines = [x.model_copy(update={"menu_item_id": coke}) if x.price == 3000 else x
                     for x in bill.lines]  # fmt: skip
            bill = edited(bill, lines=lines)
        self.push(bill, t)
        return bill

    def refund(
        self, bill: p.Order, items: list[tuple[int, str]], t: float, *, pay: int = 1, **kw: Any
    ) -> p.OrderEvent:
        """Line 0 is the Coke and 1 the quesadilla; payment 0 is the card and 1 the cash."""
        kw = {"shift": self.shift.id, "manager": self.manager} | kw
        return _refund(self.rig, bill, self.tablet, kw.pop("shift"), self.cashier,
                       kw.pop("manager"), items, pay=pay, t=t, **kw)  # fmt: skip

    def give_back(
        self, bill: p.Order, items: list[tuple[int, str]], t: float, **kw: Any
    ) -> p.Order:
        """The bill with one more refund, pushed the day it was made."""
        done = edited(bill, events=[*bill.events, self.refund(bill, items, t, **kw)],
                      updated_at=at(t))  # fmt: skip
        self.push(done, t)
        return done

    def get(self, path: str, start: str, end: str, **params: Any) -> Any:
        params = {"start": start, "end": end, "location_id": str(CENTRO)} | params
        params = {k: v for k, v in params.items() if v is not None}
        r = self.qr.api.get(path, params=params, headers=self.qr.bearer(OWNER))
        assert r.status_code == 200, r.text
        return r.json()

    def dash(self, start: str, end: str | None = None, **params: Any) -> Any:
        return self.get("/v1/reports/dashboard", start, end or start, **params)

    def statement(self, start: str, end: str, **params: Any) -> Any:
        return self.get("/v1/finance/income-statement", start, end, **params)

    def sales(self, start: str, end: str | None = None, **params: Any) -> tuple[int, int]:
        """(net sales without IVA, tickets) of the owner's home screen."""
        d = self.dash(start, end, **params)
        return d["net_sales"]["value"], d["tickets"]["value"]

    def rows(self, sql: str, *args: Any) -> list[tuple[Any, ...]]:
        self.rig.conn.execute("set local role postgres")
        got = self.rig.conn.execute(sql, args).fetchall()
        self.rig.conn.rollback()
        return got

    def ask(self, rpc: str, *args: Any) -> Any:
        """An agent's RPC as the owner: its envelope."""
        conn = self.rig.conn
        claims = {"tenant_id": str(self.rig.tenant), "location_ids": None, "app_role": "owner",
                  "session": "account"}  # fmt: skip
        conn.execute("set local role authenticated")
        conn.execute("select set_config('request.jwt.claims', %s, true)", [json.dumps(claims)])
        row = conn.execute(f"select api.{rpc}", args).fetchone()
        conn.rollback()
        assert row is not None
        return row[0]

    def costs(self, item: UUID, date: str) -> None:
        """The dish costs $10 to cook that day (the fixture deletes the row by its price)."""
        admin(self.rig, "insert into public.dish_cost_snapshot (tenant_id, menu_item_id,"
                        " location_id, date, cost, price_net, margin, confidence)"
                        " values (%s, %s, %s, %s, 1000, 3001, 2001, 'confirmed')",
              self.rig.tenant, item, CENTRO, date)  # fmt: skip

    def day(self, date: str, where: UUID = CENTRO) -> tuple[Any, ...] | None:
        """The day of the daily sales, with IVA: (net sales, tickets, guests, discounts)."""
        got = self.rows(
            "select net_sales, tickets, guests, discounts from app.v_daily_sales"
            " where location_id = %s and business_date = %s",
            where,
            date,
        )
        return got[0] if got else None

    def mix(self, date: str) -> tuple[Any, ...] | None:
        """The dish's row of the product mix, with IVA: (units, net, units refunded)."""
        got = self.rows(
            "select units, net, refunded_units from app.v_item_sales_daily"
            " where location_id = %s and business_date = %s and menu_item_id = %s",
            CENTRO,
            date,
            self.rig.item,
        )
        return got[0] if got else None

    def facts(self) -> list[tuple[Any, ...]]:
        """Every POS fact with its version and its batch's 'data as of': what a write changes."""
        return self.rows(
            """select t.id, t.version, t.updated_at, b.applied_at,
                      (select array_agg((l.id, l.version)::text order by l.id)
                       from public.sale_line l where l.ticket_id = t.id),
                      (select array_agg((y.id, y.version)::text order by y.id)
                       from public.payment y where y.ticket_id = t.id)
               from public.sale_ticket t join public.import_batch b on b.id = t.batch_id
               join public.source s on s.id = t.source_id and s.kind = 'mermia_pos'
               where t.tenant_id = %s order by t.id""",
            self.rig.tenant,
        )


@pytest.fixture
def shop(conn: Any, db_url: str) -> Iterator[Shop]:
    with restaurant(conn, db_url) as (rig, qr):
        for place in (CENTRO, POLANCO):
            admin(rig, "insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)"
                  " values (%s, %s, '2026-11-01')", rig.tenant, place)  # fmt: skip
        # every day sold on is before the business today, so inside the window of the facts
        rig.conn.execute("set app.today = '2027-01-31'")
        rig.conn.commit()
        yield Shop(rig, qr)
        admin(rig, "delete from public.dish_cost_snapshot where cost = 1000 and price_net = 3001")


@pytest.fixture
def water(shop: Shop) -> Iterator[UUID]:
    """Another dish of the seed's menu, sold at any price (as the rig's own)."""
    ((item,),) = shop.rows(
        "select id from public.menu_item where tenant_id = %s and name = 'Agua natural'",
        shop.rig.tenant,
    )
    open_price(shop.rig.db_url, item, True)
    yield item
    open_price(shop.rig.db_url, item, False)


def test_a_dish_refunded_the_same_day_lowers_that_days_sales_and_product_mix(shop: Shop) -> None:
    bill = shop.sell()
    assert shop.sales(THU) == (13448, 1)
    assert shop.day(THU) == (15600, 1, 2, 0)

    shop.give_back(bill, [(1, "1")], 60, pay=0, tip=750)  # its tip is given back too: not a sale

    assert shop.sales(THU) == (13448 - 4138, 1)  # one ticket, as before
    assert shop.dash(THU)["average_ticket"]["value"] == 9310
    assert shop.day(THU) == (15600 - 4800, 1, 2, 0)
    assert shop.mix(THU) == (D(3), 15600 - 4800, D(1))
    (dish,) = shop.dash(THU)["bottom_items"]
    assert (D(dish["units"]), dish["net_sales"]) == (D(3), 9310)
    lines = shop.statement(THU, THU)["total"]["lines"]
    assert (lines["net_sales"], lines["tips"]) == (9310, 750)
    assert gap(shop.rig, bill.id) is None


def test_a_dish_refunded_later_lowers_the_day_it_was_refunded_not_the_sales(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    before = shop.dash(SAT)
    shop.sell(4 * DAY)
    shop.give_back(sat, [(0, "1")], 4 * DAY + 60)

    assert shop.dash(SAT) == before  # what was seen on Saturday stays
    assert shop.sales(MON) == (13448 - 2586, 1)
    assert shop.mix(SAT) == (D(4), 15600, D(0))
    assert shop.mix(MON) == (D(3), 12600, D(1))
    # the week holds both, by day and in total
    week = shop.statement("2026-12-01", MON, granularity="day")
    assert [x["lines"]["net_sales"] for x in week["periods"]] == [0, 0, 0, 0, 13448, 0, 10862]
    assert week["total"]["lines"]["net_sales"] == 13448 + 10862
    assert not [s for s in week["total"]["quality"]["missing_es"] if "Soft Restaurant" in s]


def test_a_refund_after_midnight_is_of_the_business_day_that_has_not_ended(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    shop.give_back(sat, [(0, "1")], 2 * DAY + 11 * 60)  # Sunday 01:00, before the 05:00 cutoff
    assert shop.sales(SAT) == (13448 - 2586, 1)
    assert shop.day("2026-12-06") is None


def test_a_day_with_only_a_refund_exists_with_a_negative_sale(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    shop.give_back(sat, [(0, "1")], 4 * DAY)

    assert shop.day(MON) == (-3000, 0, 0, 0)
    assert shop.mix(MON) == (D(-1), -3000, D(1))
    # the range that holds the sale and the refund is right to the centavo
    assert shop.sales(SAT, MON) == (13448 - 2586, 1)
    monday = shop.dash(MON)
    assert (monday["tickets"]["value"], monday["average_ticket"]["value"]) == (0, 0)
    assert monday["gross_margin_pct"]["value"] is None
    # the contract holds no negative sales (`StatementLines.net_sales`): 0, and it is said
    said = monday["quality"]["missing_es"]
    assert monday["net_sales"]["value"] == 0
    assert (
        "Se devolvió $25.86 sin IVA más de lo que se vendió: las ventas se muestran en $0" in said
    )
    assert not [s for s in said if "importa" in s], said  # no import had a part in it
    # the day after compares with it without dividing by zero
    assert shop.dash("2026-12-14")["net_sales"]["previous"] == monday["net_sales"]["value"]


def test_two_refunds_of_one_line_give_back_exactly_the_line(shop: Shop) -> None:
    bill = shop.sell()
    once = shop.give_back(bill, [(0, "1")], 60)
    assert shop.sales(THU) == (13448 - 2586, 1)
    shop.give_back(once, [(0, "1")], 70)
    assert shop.sales(THU) == (8276, 1)  # the quesadillas alone: no centavo of IVA is left over
    assert shop.mix(THU) == (D(2), 9600, D(2))


def test_a_whole_bill_given_back_on_two_payments_leaves_nothing_sold(shop: Shop) -> None:
    """#1851, "Devolver toda la cuenta": the card's $75 and the cash's $81 are one refund."""
    bill, t = shop.sell(), 4 * DAY
    whole, items = uuid4(), [(x.id, D(2)) for x in bill.lines]
    parts = []
    for pay in bill.payments:
        said: dict[str, Any] = {
            "payment_id": pay.id, "shift_id": shop.shift.id, "items": items,
            "amount": pay.amount, "tip": pay.tip, "cycle": 0, "whole_bill_id": whole,
        }  # fmt: skip
        event_id = uuid4()
        key = pin.proof_key(
            verifier_key(shop.rig.salts[shop.tablet]), shop.rig.pin_keys[shop.manager]
        )
        message = pin.dish_refund_authorization_message(
            shop.manager,
            shop.tablet,
            event_id,
            at(t),
            order_id=bill.id,
            reason_code="no_llego",
            **said,
        )
        listed = [p.RefundItem(line_id=x, qty=q) for x, q in items]
        parts.append(p.OrderEvent(
            id=event_id, kind=p.OrderEventKind.dish_refunded, at=at(t), by=shop.cashier,
            authorized_by=shop.manager, authorization_proof=pin.prove(key, message),
            device_id=shop.tablet, reason_code="no_llego",
            data=p.DishRefundData(**said | {"items": listed}).model_dump(mode="json"),
        ))  # fmt: skip
    shop.push(edited(bill, events=[*bill.events, *parts], updated_at=at(t)), t)
    assert shop.sales(THU) == (13448, 1)
    assert shop.day(MON) == (-15600, 0, 0, 0)
    assert shop.mix(MON) == (D(-4), -15600, D(4))
    assert shop.sales(THU, MON) == (0, 1)


def test_two_dishes_refunded_apart_leave_what_was_kept(shop: Shop) -> None:
    bill = shop.sell()
    done = shop.give_back(bill, [(0, "2")], 60)
    shop.give_back(done, [(1, "1")], 70, pay=0)
    assert shop.sales(THU) == (4138, 1)
    assert shop.mix(THU) == (D(1), 4800, D(3))


def test_pushing_and_projecting_again_subtracts_once_and_writes_nothing(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    done = shop.give_back(sat, [(0, "1")], 4 * DAY)
    facts = shop.facts()
    assert len(facts) == 2

    shop.push(done, 4 * DAY + 60)
    shop.push(sat, 4 * DAY + 70)  # a tablet that does not know the refund yet
    again = sales_reproject.reproject(shop.rig.conn, shop.rig.tenant, order_id=sat.id)

    assert again.held == {}
    assert shop.facts() == facts
    assert shop.sales(SAT, MON) == (13448 - 2586, 1)


@pytest.mark.parametrize("first", ["sale", "refund"])
def test_a_refund_that_arrives_before_or_after_the_sale_ends_the_same(
    shop: Shop, first: str
) -> None:
    """Sold on Saturday at 23:00 with no internet and refunded on Sunday at 08:00; the tablet that
    refunded sends the whole bill, before or after the one that sold it."""
    sold, back = 2 * DAY + 9 * 60, 2 * DAY + 18 * 60
    bill = _bill(shop.rig, shop.tablet, shop.cashier, shop.shift.id, sold, opened_at=at(sold),
                 business_date=at(sold).date(), guests=2)  # fmt: skip
    done = edited(bill, events=[shop.refund(bill, [(0, "1")], back)], updated_at=at(back))
    shop.push(None, sold)  # Saturday's PINs
    for order in (bill, done) if first == "sale" else (done, bill):
        shop.push(order, back)
    assert gap(shop.rig, bill.id) is None
    assert shop.day(SAT) == (15600, 1, 2, 0)
    assert shop.day("2026-12-06") == (-3000, 0, 0, 0)


def test_a_refund_no_manager_proved_waits_for_review_and_counts_once_cleared(shop: Shop) -> None:
    bill = shop.sell()
    shop.give_back(bill, [(0, "1")], 60, manager=None)
    assert gap(shop.rig, bill.id) == "held: permission_missing"
    assert shop.sales(THU) == (13448, 1)  # as the sale: its last clean version

    _clear(shop, bill)
    assert shop.sales(THU) == (13448 - 2586, 1)


def test_a_refund_over_the_rule_counts_what_the_corte_counts_once_cleared(shop: Shop) -> None:
    """Both Cokes back on Thursday, and a third that was never sold: the money went ($30)."""
    bill = shop.sell()
    both = shop.refund(bill, [(0, "2")], 60)
    third = shop.refund(bill, [(0, "1")], 65)
    shop.push(edited(bill, events=[both, third], updated_at=at(65)), 65)
    assert gap(shop.rig, bill.id) == "held: sync_conflict"
    _clear(shop, bill)

    corte = shop.qr.api.get(f"/v1/shifts/{shop.shift.id}", headers=shop.qr.bearer(OWNER)).json()
    assert corte["dish_refunds"] == 9000
    assert shop.day(THU) == (15600 - 9000, 1, 2, 0)
    # the dish gives back only what was sold of it; the rest has no dish
    assert shop.mix(THU) == (D(2), 9600, D(2))


def test_a_refund_paid_by_another_locations_drawer_lowers_the_bills_location(shop: Shop) -> None:
    bar = shop.rig.device(POLANCO)
    there = a_shift(bar, POLANCO, shop.cashier, closed=False)
    shop.push(None, 0, tablet=bar, shifts=(there,))
    bill = shop.sell()
    shop.give_back(bill, [(0, "1")], 60, shift=there.id)
    assert gap(shop.rig, bill.id) == "held: sync_conflict"  # #1689: not a drawer of this place
    _clear(shop, bill)
    assert shop.day(THU) == (12600, 1, 2, 0)
    assert shop.day(THU, POLANCO) is None


def test_a_reopened_bill_takes_its_refund_out_with_its_sale(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    done = shop.give_back(sat, [(0, "1")], 4 * DAY)
    stored = shop.rig.stored(done.id)
    assert stored is not None
    reopened = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.reopened, at=at(4 * DAY + 10), by=shop.manager,
        device_id=shop.tablet, reason_code="error",
    )  # fmt: skip
    shop.push(edited(stored, status=p.OrderStatus.open, closed_at=None, reopen_count=1,
                     events=[*stored.events, reopened], updated_at=at(4 * DAY + 10)),
              4 * DAY + 10)  # fmt: skip
    assert (shop.day(SAT), shop.day(MON)) == (None, None)


def test_a_bill_merged_into_another_keeps_its_refund_once(shop: Shop) -> None:
    """A's dishes were rung on B and A was merged into it: once cleared they count in B, and what
    A gave back is still taken off, once."""
    a = shop.give_back(shop.sell(), [(0, "1")], 60)
    b = shop.sell(90)
    assert shop.day(THU) == (31200 - 3000, 2, 4, 0)
    stored = shop.rig.stored(a.id)
    assert stored is not None
    merged = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.merged_out, at=at(120), by=shop.cashier,
        device_id=shop.tablet,
    )  # fmt: skip
    shop.push(edited(stored, merged_into_order_id=b.id, events=[*stored.events, merged],
                     updated_at=at(120)), 120)  # fmt: skip
    assert gap(shop.rig, a.id) == "held: merged_into"
    _clear(shop, a)
    assert gap(shop.rig, a.id) == "merged_away"
    assert shop.day(THU) == (15600 - 3000, 1, 2, 0)
    assert shop.mix(THU) == (D(3), 12600, D(1))


def test_all_the_branches_add_up_and_the_week_before_compares_net(shop: Shop) -> None:
    bar = shop.rig.device(POLANCO)
    there = a_shift(bar, POLANCO, shop.cashier, closed=False)
    admin(shop.rig, "insert into public.staff_location (tenant_id, staff_id, location_id)"
                    " values (%s, %s, %s)", shop.rig.tenant, shop.cashier, POLANCO)  # fmt: skip
    other = _bill(shop.rig, bar, shop.cashier, there.id, location_id=POLANCO)
    shop.push(other, 0, tablet=bar, shifts=(there,))
    bill = shop.sell()
    shop.give_back(bill, [(1, "1")], 60)
    assert shop.sales(THU, location_id=None) == (13448 + 9310, 2)
    assert shop.sales(THU, location_id=str(POLANCO)) == (13448, 1)
    # one day compares with the same weekday a week before
    assert shop.dash("2026-12-10")["net_sales"]["previous"] == 9310


def test_the_agents_breakdowns_subtract_the_refund_and_count_no_ticket(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    shop.give_back(sat, [(0, "1")], 4 * DAY)  # in cash, Monday at 14:00
    for dim, want in {
        "payment_method": {("card", 7500, 1), ("cash", 8100 - 3000, 1)},
        "channel": {("dine_in", 12600, 1)},
        "hour": {("14:00", 12600, 1)},
        "weekday": {("saturday", 15600, 1), ("monday", -3000, 0)},
    }.items():
        got = shop.rows(
            "select key, net_sales, tickets from app.breakdown_rows(%s, %s, %s, %s)",
            dim, [CENTRO], SAT, MON,
        )  # fmt: skip
        assert set(got) == want, dim


def test_the_units_a_recipe_cost_is_taken_from_keep_the_refunded_dish(shop: Shop) -> None:
    bill = shop.sell()
    shop.give_back(bill, [(0, "1")], 60)
    (row,) = shop.rows(
        "select units, net from app.item_cost_rows(%s, %s, %s) where menu_item_id = %s",
        [CENTRO], THU, THU, shop.rig.item,
    )  # fmt: skip
    assert row == (D(4), 12600)  # four were cooked, three were paid


def _as_before_the_migration(shop: Shop) -> None:
    """The stored refunds with no facts, and the migration's last statement, which lists them."""
    rig = shop.rig
    admin(rig, "delete from public.payment y using public.sale_ticket t"
               " where t.id = y.ticket_id and t.refund_of is not null")  # fmt: skip
    admin(rig, "delete from public.sale_line l using public.sale_ticket t"
               " where t.id = l.ticket_id and t.refund_of is not null")  # fmt: skip
    admin(rig, "delete from public.sale_ticket where refund_of is not null")
    queue = MIGRATION.read_text()
    rig.conn.execute("set local role postgres")
    rig.conn.execute(queue[queue.index("insert into public.pos_sales_gap as g") :])
    rig.conn.commit()


@contextmanager
def _the_api_before_this_change() -> Iterator[None]:
    """It still runs for minutes over the migrated database: its facts have no `refunds` key."""
    whole = sales_facts.TicketFacts.as_json

    def old(self: sales_facts.TicketFacts) -> dict[str, Any]:
        return {k: v for k, v in whole(self).items() if k != "refunds"}

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(sales_facts.TicketFacts, "as_json", old)
        yield


def test_refunds_stored_before_this_change_are_picked_up_by_the_hourly_job(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    shop.give_back(sat, [(0, "1")], 4 * DAY)
    _as_before_the_migration(shop)
    assert shop.day(MON) is None
    assert gap(shop.rig, sat.id) == "refused"

    with _the_api_before_this_change():
        reproject_job.heal(shop.rig.conn)
    assert gap(shop.rig, sat.id) == "refused"  # still waiting for the job that can

    reproject_job.heal(shop.rig.conn)
    assert gap(shop.rig, sat.id) is None
    assert shop.day(MON) == (-3000, 0, 0, 0)


def test_the_api_before_this_change_does_not_take_out_a_refund_already_counted(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    shop.give_back(sat, [(0, "1")], 4 * DAY)
    with _the_api_before_this_change():
        sales_reproject.reproject(shop.rig.conn, shop.rig.tenant, order_id=sat.id)
    assert shop.day(MON) == (-3000, 0, 0, 0)
    assert gap(shop.rig, sat.id) == "refused"

    reproject_job.heal(shop.rig.conn)
    assert gap(shop.rig, sat.id) is None
    assert shop.day(MON) == (-3000, 0, 0, 0)


def test_a_refund_first_pushed_to_the_api_before_this_change_is_healed(shop: Shop) -> None:
    with _the_api_before_this_change():
        sat = shop.sell(2 * DAY)
        assert gap(shop.rig, sat.id) is None  # nothing to redo in a bill with no refund
        shop.give_back(sat, [(0, "1")], 4 * DAY)
    assert (shop.day(SAT), shop.day(MON)) == ((15600, 1, 2, 0), None)
    assert gap(shop.rig, sat.id) == "refused"

    reproject_job.heal(shop.rig.conn)
    assert gap(shop.rig, sat.id) is None
    assert shop.day(MON) == (-3000, 0, 0, 0)


@pytest.mark.parametrize("queued_by", ["the migration", "the API before this change"])
@pytest.mark.parametrize("first", ["source", "target"])
def test_a_cleared_merge_stays_cleared_while_its_targets_refunds_wait(
    shop: Shop, first: str, queued_by: str
) -> None:
    """The job takes a day's bills by id: the merged one before the one it went into, or after."""
    a, b = sorted((shop.sell(), shop.sell(30)), key=lambda x: x.id, reverse=first == "target")
    merged = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.merged_out, at=at(120), by=shop.cashier,
        device_id=shop.tablet,
    )  # fmt: skip
    shop.push(edited(a, merged_into_order_id=b.id, events=[*a.events, merged],
                     updated_at=at(120)), 120)  # fmt: skip
    _clear(shop, a)
    shop.give_back(b, [(0, "1")], 130)
    assert gap(shop.rig, a.id) == "merged_away"

    if queued_by == "the migration":
        _as_before_the_migration(shop)
    else:
        with _the_api_before_this_change():
            sales_reproject.reproject(shop.rig.conn, shop.rig.tenant, order_id=b.id)
    assert gap(shop.rig, b.id) == "refused"
    reproject_job.heal(shop.rig.conn)

    assert (gap(shop.rig, a.id), gap(shop.rig, b.id)) == ("merged_away", None)
    assert shop.day(THU) == (15600 - 3000, 1, 2, 0)


def test_the_agents_ratios_need_a_period_that_kept_some_money(shop: Shop) -> None:
    """Two Saturday bills give back $108 each on Monday: a quesadilla on the card, the Cokes in
    cash. Monday sells $156 or nothing, so it keeps less than $0."""
    monday, item = json.dumps({"from": MON, "to": MON}), shop.rig.item
    shop.costs(item, MON)
    for n in range(2):
        bill = shop.give_back(shop.sell(2 * DAY + n), [(1, "1")], 4 * DAY + n, pay=0)
        shop.give_back(bill, [(0, "2")], 4 * DAY + 10 + n)

    def refused(rpc: str, *args: Any) -> None:
        answer = shop.ask(rpc, *args)
        assert (answer["ok"], answer.get("error", {}).get("code")) == (False, "no_data"), answer

    for sold in (0, 15600):
        if sold:
            shop.sell(4 * DAY + 60)
        assert shop.day(MON) == (sold - 21600, 1 if sold else 0, 2 if sold else 0, 0)
        refused("get_top_dishes(%s::jsonb, 'margin_pct', 'desc', 5, %s)", monday, CENTRO)
        refused("compare_locations('food_cost_pct', %s::jsonb, %s)", monday, [CENTRO])
        refused("compare_periods('food_cost_pct', %s::jsonb, %s::jsonb, %s)",
                monday, monday, CENTRO)  # fmt: skip
        refused("get_food_cost_pct(%s::jsonb, %s)", monday, CENTRO)
        # nor is a dish given back more often than sold among the least sold
        refused("get_top_dishes(%s::jsonb, 'units', 'asc', 5, %s)", monday, CENTRO)


def test_a_dish_refunded_as_often_as_sold_is_listed_with_0_units_when_it_costs(
    shop: Shop, water: UUID
) -> None:
    thu = json.dumps({"from": THU, "to": THU})
    done = shop.give_back(shop.sell(coke=water), [(1, "1")], 60, pay=0)
    shop.give_back(done, [(1, "1")], 70)
    top = "get_top_dishes(%s::jsonb, 'units', 'asc', 5, %s)"

    def listed() -> list[int]:
        return [x["value"]["raw"] for x in shop.ask(top, thu, CENTRO)["data"]["rows"]]

    assert listed() == [2]
    shop.costs(shop.rig.item, THU)
    assert listed() == [0, 2]


def test_the_food_cost_by_category_and_its_coverage_stand_a_dish_that_gave_back_more(
    shop: Shop, water: UUID
) -> None:
    """Monday: 2 quesadillas and 2 waters sold, and 4 waters of Saturday given back. The waters
    keep -$60 (their category has no ratio), the quesadillas $96 / 1.16 = $82.76 for $20."""
    monday = json.dumps({"from": MON, "to": MON})
    for n in range(2):
        shop.give_back(shop.sell(2 * DAY + n, coke=water), [(0, "2")], 4 * DAY + n)
    shop.sell(4 * DAY + 60, coke=water)
    shop.costs(shop.rig.item, MON)

    data = shop.ask("get_food_cost_pct(%s::jsonb, %s, 'category')", monday, CENTRO)["data"]
    assert data["theoretical"]["raw"] == pytest.approx(24.1663, abs=0.001)
    assert data["coverage"]["raw"] == 100  # never over it: $96 of the $36 kept
    shop.costs(water, MON)
    data = shop.ask("get_food_cost_pct(%s::jsonb, %s, 'category')", monday, CENTRO)["data"]
    assert [x["food_cost"]["raw"] > 0 for x in data["by_category"]] == [True]


def test_moving_the_start_date_counts_the_bills_it_removes_not_their_refunds(shop: Shop) -> None:
    shop.give_back(shop.sell(), [(0, "1")], 60)
    moved = sales_approvals.set_cutover(
        shop.rig.conn, shop.rig.tenant, CENTRO, dt.date(2026, 12, 20), user_id=OWNER
    )
    assert moved.code == "set"
    _, _, _, now = audited(shop.rig, "pos_sales.cutover_set", CENTRO)[-1]
    assert (now["tickets_removed"], now["total_removed"]) == (1, 12600)


def test_a_bill_held_again_says_what_of_it_counts_net_of_its_refunds(shop: Shop) -> None:
    done = shop.give_back(shop.sell(), [(0, "1")], 60)
    shop.give_back(done, [(0, "1")], 70, manager=None)
    assert gap(shop.rig, done.id) == "held: permission_missing"
    thu = json.dumps({"from": THU, "to": THU})
    held = shop.ask("get_sales_summary(%s::jsonb, %s)", thu, CENTRO)["meta"]["held_sales"]
    assert (held["count"], held["counted"]["raw"]) == (1, 12600)


def test_a_refund_dated_past_tomorrow_waits_and_the_sale_stays(shop: Shop) -> None:
    bill = shop.sell()
    late = shop.refund(bill, [(0, "1")], 400 * DAY)
    shop.push(edited(bill, events=[late], updated_at=at(60)), 60)
    assert gap(shop.rig, bill.id) == "held: identity_unverified"  # no PIN covers that instant
    _clear(shop, bill)
    assert gap(shop.rig, bill.id) == "out_of_window"
    assert shop.sales(THU) == (13448, 1)


def _clear(shop: Shop, bill: p.Order) -> None:
    sales_approvals.clear_hold(
        shop.rig.conn, shop.rig.tenant, bill.id, change_seq=held_seq(shop.rig, bill.id),
        user_id=OWNER,
    )  # fmt: skip


def test_a_new_cutoff_does_not_move_a_refund_already_counted(shop: Shop) -> None:
    sat = shop.sell(2 * DAY)
    done = shop.give_back(sat, [(0, "1")], 2 * DAY + 11 * 60)  # Sunday at 01:00: Saturday's
    before = (shop.day(SAT), shop.day("2026-12-06"))
    assert before == ((12600, 1, 2, 0), None)
    # in one transaction that is rolled back: the location is the seed's, shared with other tests
    conn = shop.rig.conn
    conn.execute("set local role postgres")
    conn.execute("update public.location set business_day_cutoff = '00:00' where id = %s", [CENTRO])
    moved = conn.execute(
        "select app.pos_sales_refund_day(%s, %s, %s, %s)",
        [shop.rig.tenant, CENTRO, sat.business_date, at(2 * DAY + 11 * 60)],
    ).fetchone()
    assert moved == (dt.date(2026, 12, 6),)  # what a refund not yet counted would get
    facts = sales_facts.project(done)
    assert facts is not None
    conn.execute(
        "select app.pos_sales_write_refunds(%s, %s, app.pos_sales_fact_id(%s, 'order', %s), %s)",
        [shop.rig.tenant, CENTRO, shop.rig.tenant, sat.id, Jsonb(facts.as_json())],
    )
    days = conn.execute(
        "select array_agg(business_date) from public.sale_ticket where refund_of is not null"
        " and tenant_id = %s", [shop.rig.tenant],
    ).fetchone()  # fmt: skip
    conn.rollback()
    assert days == ([dt.date(2026, 12, 5)],)


def test_the_review_list_says_what_the_reports_count(shop: Shop) -> None:
    done = shop.give_back(shop.sell(), [(0, "1")], 60)
    shop.give_back(done, [(0, "1")], 70, manager=None)  # held again
    (row,) = shop.get("/v1/sales/review", THU, THU)["items"]
    assert (row["total"], row["counted_total"]) == (15600, 12600)


def test_a_group_that_gave_back_more_than_it_sold_has_no_share(shop: Shop) -> None:
    """Three quesadillas of Saturday given back in cash on Monday, which sells $75 on the card
    and $81 in cash."""
    for n in range(3):
        shop.give_back(shop.sell(2 * DAY + n), [(1, "1")], 4 * DAY + n)
    shop.sell(4 * DAY + 60)
    got = shop.ask(
        "get_sales_breakdown(%s::jsonb, 'payment_method', %s)",
        json.dumps({"from": MON, "to": MON}), CENTRO,
    )  # fmt: skip
    RpcEnvelope[SalesBreakdownData].model_validate_json(json.dumps(got))
    rows = {x["key"]: (x["net_sales"]["raw"], x["share"]["raw"]) for x in got["data"]["rows"]}
    assert rows == {"card": (7500, 100), "cash": (-6300, 0)}


def test_the_refund_of_a_bill_merged_away_after_it_keeps_its_iva(shop: Shop) -> None:
    """A tablet that did not know the bill was closed and refunded merges it into another."""
    other = shop.sell(90)
    bill = shop.rig.stored(shop.give_back(shop.sell(), [(0, "1")], 60).id)
    assert bill is not None
    void = p.LineVoid(at=at(120), by=shop.cashier, reason_code="unida", was_prepared=False)
    out = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.merged_out, at=at(120),
                       by=shop.cashier, device_id=shop.tablet)  # fmt: skip
    lines = [x.model_copy(update={"void": void}) for x in bill.lines]
    shop.push(edited(bill, lines=lines, merged_into_order_id=other.id,
                     events=[*bill.events, out], updated_at=at(120)), 120)  # fmt: skip
    _clear(shop, bill)
    assert shop.sales(THU) == (13448 - 2586, 1)


def test_an_over_refund_once_cleared_never_takes_off_more_than_was_sold(
    shop: Shop, water: UUID
) -> None:
    """Both quesadillas ($96) on the $81 of cash: over by its payment. Then one on the card."""
    bill = shop.sell(coke=water)
    bill = shop.give_back(bill, [(1, "2")], 60)
    _clear(shop, bill)
    bill = shop.give_back(bill, [(1, "1")], 62, pay=0)
    _clear(shop, bill)
    assert shop.day(THU) == (15600 - 14400, 1, 2, 0)
    assert shop.mix(THU) == (D(1), 4800, D(1))
