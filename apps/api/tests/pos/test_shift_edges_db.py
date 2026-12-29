"""#377 to #380, contract v0.10: the shift report and the snapshot against the database, in
centavos (minutes after T0, as the rig counts).

On top of `shift_rig`'s day (Centro's S1, open from -60 to 200 on the Centro tablet, with orders
A 116.00 cash and B 58.00 card), a second Centro tablet opens S2 at 150, and a third one has a
shift left open since 30 days before (STALE):

- H: 200.00, 80.00 cash into S1 at 100 (still open then), 120.00 card into S2 at 210, closed at
  211 on the second tablet -> S2 (#377: an open order is in no shift's sale);
- R: 100.00 cash into S1 at 120, closed at 121; given back at 250, after S1's close -> S1,
  whose money keeps it as counted and lists the refund (#377);
- Y: a whole courtesy of 50.00 closed at 220 on the Centro tablet, whose S1 closed at 200 ->
  S2, not STALE (#378);
- Z: 80.00 cash into S1 at 130, 120.00 card into a shift no shift of Centro has at 212, closed at
  213 on the second tablet -> S1, its last known shift (#379);
- W: 150.00 into a shift no shift of Centro has at 214, closed at 214 on the second tablet ->
  S2, the shift open on the tablet that ended it (#379);
- V: 100.00, opened the day before (its business date), paid only into no shift of Centro at
  216 and closed then on the second tablet -> S2 (#379; v0.9's read never fetched it);
- K: open, 30.00 cash into S1 at 140: the second tablet's snapshot carries S1 (#380);
- C: 50.00 cancelled at 145 on the Centro tablet with no payment; reopened at 230 on the second
  tablet, 50.00 cash into S2 at 235, closed at 236 -> S1, where it first ended (review M1);
  its cash is S2's.

S1 = A 11600 + B 5800 + R 10000 + Z 20000 + C 5000 = 52400 (tax without C 1600 + 800 + 1379 +
2759 = 6538); S2 = H 20000 + Y 0 + W 15000 + V 10000 = 45000; STALE = 0. Centro's facts: 87400
in 8 tickets on T0, and V's 10000 the day before.
"""

import datetime as dt
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import Pairing
from push_rig import T0, Rig, at
from pydantic import JsonValue
from route_rig import auth, give_token
from sales_rig import day_sales, edited, gap, ticket
from shift_rig import FLOAT, SENT, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot
from tamal_pos_core.shift_report import shift_report

pytestmark = pytest.mark.db

CUTOVER = "2026-10-12"
"""Centro's Tamal start date, as `conftest.CUTOVER`: before every order of the day."""


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@dataclass
class Edges:
    day: Day
    second: UUID
    s2: p.Shift
    stale: p.Shift
    orders: dict[str, p.Order]


def _report(day: Day, device: UUID, shift: UUID) -> p.ShiftReport:
    answer = day.report_get(device, shift)
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


def _pay(shift: UUID, check: UUID, amount: int, t: float, device: UUID, by: UUID, *,
         cash: bool = False) -> p.Payment:  # fmt: skip
    method = p.PaymentMethod.cash if cash else p.PaymentMethod.card
    return p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=method, amount=amount,
        created_at=at(t), created_by=by, device_id=device,
    )  # fmt: skip


def _end(
    order: p.Order, t: float, device: UUID, by: UUID, *, free: bool = False, **changes: Any
) -> p.Order:
    """Closed at `t`. `free`: "Cerrar cuenta · $0.00" (#1854, contract 0.241.0), whose `closed`
    event names the dishes it saw; a bill closed with no payment that names none is held."""
    named: list[JsonValue] = [str(x.id) for x in changes.get("lines", order.lines)]
    closing = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.closed, at=at(t), by=by,
                           device_id=device,
                           data={"line_ids": named} if free else {})  # fmt: skip
    return edited(
        order, events=[*order.events, closing], status=p.OrderStatus.closed, closed_at=at(t),
        updated_at=at(t), **changes,
    )  # fmt: skip


def _shift_of(day: Day, device: UUID, opened: float, **fields: Any) -> p.Shift:
    return day.shift.model_copy(
        update={
            "id": uuid4(), "device_id": device, "opened_at": at(opened),
            "status": p.ShiftStatus.open, "close": None, "updated_at": at(opened), "flags": [],
            "received": [], "recount": None, **fields,
        }
    )  # fmt: skip


@pytest.fixture
def edges(world: tuple[Rig, Pairing]) -> Edges:
    rig = world[0]
    # Centro's sales reach the facts (as `conftest.sales_day` does): T0's day is today, the
    # location has a Tamal start date before it, and every push carries the PIN sessions
    # behind its acts, so no order is held for want of them.
    rig.conn.execute(f"set app.today = '{T0.date().isoformat()}'")
    rig.conn.execute("set local role postgres")
    rig.conn.execute(
        "insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)"
        " values (%s, %s, %s)",
        (rig.tenant, rig.here, CUTOVER),
    )
    rig.conn.commit()
    rig.prove = True
    day = push_day(*world)
    rig, centro, who, s1 = day.rig, day.centro, day.cashier, day.shift.id
    second, third = rig.device(rig.here), rig.device(rig.here)
    day.tokens[second] = give_token(rig, second)
    s2 = _shift_of(day, second, 150)
    old = T0 - dt.timedelta(days=30)
    stale = _shift_of(day, third, -30 * 1440, business_date=old.date())

    def one(device: UUID, price: int, t: float) -> tuple[p.Order, UUID]:
        check = uuid4()
        line = rig.line(device, check, who, price=price, t=t)
        return rig.order(device, who, [line], check=check, t=t), check

    h, hc = one(centro, 20000, 90)
    h = _end(h, 211, second, who, payments=[
        _pay(s1, hc, 8000, 100, centro, who, cash=True), _pay(s2.id, hc, 12000, 210, second, who),
    ])  # fmt: skip
    r, rc = one(centro, 10000, 115)
    r = _end(r, 121, centro, who, payments=[_pay(s1, rc, 10000, 120, centro, who, cash=True)])
    boss = rig.person("manager")  # a courtesy needs `pos.discount`
    gift = p.Discount(kind=p.DiscountKind.courtesy, reason_code="cortesia", at=at(215), by=boss)
    y, _ = one(centro, 5000, 215)
    y = _end(
        y, 220, centro, who, free=True, lines=[y.lines[0].model_copy(update={"discount": gift})]
    )
    z, zc = one(second, 20000, 125)
    z = _end(z, 213, second, who, payments=[
        _pay(s1, zc, 8000, 130, centro, who, cash=True), _pay(uuid4(), zc, 12000, 212, second, who),
    ])  # fmt: skip
    w, wc = one(second, 15000, 160)
    w = _end(w, 214, second, who, payments=[_pay(uuid4(), wc, 15000, 214, second, who)])
    yesterday = T0 - dt.timedelta(days=1)
    v, vc = one(second, 10000, 0)
    v = v.model_copy(update={"opened_at": yesterday, "business_date": yesterday.date()})
    # the tablet pushed the order empty when it opened it, yesterday (#1098: a PIN session
    # covers work only for the 12 hours after it was typed, so the opening must arrive then)
    v_opened = edited(v, lines=[], updated_at=yesterday)
    v = _end(v, 216, second, who, payments=[_pay(uuid4(), vc, 10000, 216, second, who)])
    k, kc = one(centro, 3000, 135)
    k = edited(k, payments=[_pay(s1, kc, 3000, 140, centro, who, cash=True)], updated_at=at(140))
    answer = rig.push(second, orders=[v_opened], sent=yesterday + dt.timedelta(minutes=5))
    assert all(x.code is None for x in answer.results), answer
    answer = rig.push(centro, orders=[r, k], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    answer = rig.push(second, orders=[h, y, z, w, v], shifts=[s2], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    answer = rig.push(third, shifts=[stale], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    given_back = r.payments[0].model_copy(
        update={"reversal": p.PaymentReversal(at=at(250), by=who, reason_code="devolucion")}
    )
    r = edited(r, payments=[given_back], updated_at=at(250))
    answer = rig.push(centro, orders=[r], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    c = _cancelled_then_paid_into(rig, s2.id, one(centro, 5000, 142), who, boss, second)
    return Edges(
        day, second, s2, stale,
        {"H": h, "R": r, "Y": y, "Z": z, "W": w, "V": v, "K": k, "C": c},
    )  # fmt: skip


def _cancelled_then_paid_into(
    rig: Rig, s2: UUID, made: tuple[p.Order, UUID], who: UUID, boss: UUID, second: UUID
) -> p.Order:
    """C: cancelled at 145 on Centro's tablet with no payment, pushed; then reopened at 230
    on `second`, 50.00 cash into S2 at 235 and closed at 236, pushed. The manager cancels and
    reopens it, so nothing holds its facts."""
    c, check = made
    centro = c.device_id
    ending = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.cancelled, at=at(145), by=boss,
                          device_id=centro)  # fmt: skip
    c = edited(
        c, status=p.OrderStatus.cancelled, cancelled_at=at(145), events=[*c.events, ending],
        updated_at=at(145),
    )  # fmt: skip
    answer = rig.push(centro, orders=[c], sent=SENT)
    assert all(x.code is None and not x.flags for x in answer.results), answer
    reopen = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.reopened, at=at(230), by=boss,
                          device_id=second)  # fmt: skip
    c = _end(
        edited(c, events=[*c.events, reopen], reopen_count=1), 236, second, who,
        payments=[_pay(s2, check, 5000, 235, second, who, cash=True)],
    )  # fmt: skip
    answer = rig.push(second, orders=[c], sent=SENT)
    assert all(x.code is None and not x.flags for x in answer.results), answer
    return c


def test_each_sale_lands_once_and_a_closed_shift_keeps_its_count(edges: Edges) -> None:
    day, o = edges.day, edges.orders
    s1 = _report(day, day.centro, day.shift.id)
    s2 = _report(day, edges.second, edges.s2.id)
    stale = _report(day, edges.second, edges.stale.id)
    # S1: A, B, R, Z and C; none of H (open while S1 took its 80.00) nor K (still open)
    c = o["C"]
    assert (s1.orders_closed, s1.net_sales, s1.tax) == (5, 47400 + 5000, 6538 + c.totals.tax)
    # its drawer as counted: R's 100.00 given back after the close stays in it; C's 50.00,
    # taken after it into S2, is in S2's drawer
    assert s1.expected_cash == 114600 + 8000 + 10000 + 8000 + 3000
    z = o["Z"]
    assert [(x.kind, x.order_id, x.at) for x in s1.after_close] == [
        (p.AfterCloseKind.paid, z.id, at(212)), (p.AfterCloseKind.closed, z.id, at(213)),
        (p.AfterCloseKind.reopened, c.id, at(230)), (p.AfterCloseKind.paid, c.id, at(235)),
        (p.AfterCloseKind.refunded, o["R"].id, at(250)),
    ]  # fmt: skip
    assert s1.after_close[-1] == p.AfterClose(
        kind=p.AfterCloseKind.refunded, at=at(250), order_id=o["R"].id, folio=o["R"].folio,
        payment_id=o["R"].payments[0].id, amount=10000,
    )  # fmt: skip
    assert (s1.paid_not_in_sales, s1.sales_paid_elsewhere) == (8000 + 3000, 12000 + 5000)
    assert [s.order_id for s in s1.stray_payments] == [o["Z"].id, o["W"].id]
    # S2: H, W and yesterday's V (only paid into no shift of Centro, ended on its tablet) and
    # the courtesy Y, not the stale shift
    assert (s2.orders_closed, s2.net_sales, s2.courtesies) == (4, 45000, 5000)
    assert sorted(s2.by_method, key=lambda m: m.method) == [
        p.MethodTotal(method=p.PaymentMethod.card, count=1, amount=12000, tips=0),
        p.MethodTotal(method=p.PaymentMethod.cash, count=1, amount=5000, tips=0),
    ]
    assert s2.sales_paid_elsewhere == 8000 + 15000 + 10000
    # C's 50.00 is cash in S2's drawer, for a sale of S1
    assert (s2.paid_not_in_sales, s2.expected_cash) == (5000, FLOAT + 5000)
    assert [s.order_id for s in s2.stray_payments] == [o["Z"].id, o["W"].id]
    assert (stale.orders_closed, stale.net_sales, stale.courtesies) == (0, 0, 0)
    assert stale.expected_cash == FLOAT and stale.stray_payments == []


def test_the_days_reports_add_up_to_the_days_sales_facts(edges: Edges) -> None:
    day = edges.day
    reports = [
        _report(day, day.centro, day.shift.id),
        _report(day, edges.second, edges.s2.id),
        _report(day, edges.second, edges.stale.id),
    ]
    sold = sum(r.net_sales for r in reports)
    tickets = sum(r.orders_closed for r in reports)
    assert (sold, tickets) == (97400, 9)
    for name in ("H", "R", "Y", "Z", "W", "V", "C"):
        order = edges.orders[name].id
        assert ticket(day.rig, order) is not None, (name, gap(day.rig, order))
    # T0's facts, plus V, which is yesterday's sale (its business date) counted in today's S2:
    # a sale's shift is of a business date at most a day from its order's (section 5.5)
    today = day_sales(day.rig, T0.date())
    before = day_sales(day.rig, (T0 - dt.timedelta(days=1)).date())
    assert today is not None and today[1:] == (87400, 8), today
    assert before is not None and before[1:] == (10000, 1), before
    assert sold == today[1] + before[1] and tickets == today[2] + before[2]


def test_a_tablet_that_starts_mid_shift_lists_no_false_stray(edges: Edges) -> None:
    day = edges.day
    answer = day.qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(day.rig.here)},
        headers=auth(day.tokens[edges.second]),
    )
    assert answer.status_code == 200, answer.text
    snap = PosSnapshot.model_validate(answer.json())
    assert day.shift.id in {s.id for s in snap.payment_shifts}
    assert all(s.status is not p.ShiftStatus.open for s in snap.payment_shifts)
    held = snap.open_orders + snap.shift_orders
    served = _report(day, edges.second, edges.s2.id)

    def printed(shifts: list[p.Shift]) -> p.ShiftReport:
        return shift_report(
            edges.s2, held, snap.cash_movements, location_name=served.location_name,
            names={}, shifts=shifts,
        )  # fmt: skip

    tablet = printed(snap.open_shifts + snap.payment_shifts)
    assert all(s in served.stray_payments for s in tablet.stray_payments)
    assert day.shift.id not in {s.shift_id for s in tablet.stray_payments}
    # v0.9's snapshot (open shifts only) listed S1's payments of H and K as strays
    assert {o.id for o in held} >= {edges.orders["H"].id, edges.orders["K"].id}
    assert day.shift.id in {s.shift_id for s in printed(snap.open_shifts).stray_payments}
    for field in ("by_method", "tips", "expected_cash", "paid_not_in_sales"):
        assert getattr(tablet, field) == getattr(served, field), field
    # the gap of contract section 8, now only for orders older than 7 business days: orders with
    # no payment into a shift of Centro that other tablets ended before the snapshot are not in
    # it; since v0.97.0 (#1507) those of the business today (W) are (`shift_orders`), and since
    # v0.264.0 (TM-1844) those of the 6 days before too, so V, yesterday's sale, is in it as well
    assert edges.orders["W"].id in {o.id for o in held}
    assert edges.orders["V"].id in {o.id for o in held}
    assert tablet.net_sales == served.net_sales
