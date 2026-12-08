"""#377 to #380 together (contract v0.10): one day of Centro, in centavos. The day's shift reports
count every sale once, and with the documented exclusion they add up to what the sales facts
project: every closed order of the location and business date, at its own totals.

Shifts: A on device 0, open from 0 to 30 (closed); B on device 1, open from 20; a shift left
open for 30 days on device 3. Orders (the sale's shift worked out by hand):

1. 200.00: 80.00 cash into A at 10, 120.00 card into B at 50, closed at 51 on device 1 -> B (#377).
2. 100.00 card into A at 20, closed at 21; the payment is given back at 70, after A's close ->
   A (#377), whose money keeps it as counted.
3. 200.00 cash into A at 10, closed at 11; reopened at 40 on device 1, 50.00 more paid into B at
   45, closed at 46 -> A, 250.00 (#377).
4. A 50.00 courtesy closed at 40 on device 0, which has no open shift then -> B, not the stale
   shift (#378).
5. 200.00: 80.00 cash into A at 10, 120.00 into no shift of Centro at 50, closed at 51 -> A
   (#379); both after A's count, so listed (#383).
6. 150.00 into no shift of Centro at 50, closed at 51 on device 1 -> B, device 1's shift (#379).
7. 40.00 into no shift of Centro, closed at -10, before any shift opened -> no report: the
   documented exclusion (the order list has it).
8. Open, 30.00 cash into A at 15 -> no sale yet.
9. 50.00 cancelled at 15 on device 0 with no payment; reopened at 40 on device 1, 50.00 cash
   into B at 45, closed at 46 -> A, where it first ended (review M1); the cash is B's.
10. 30.00 cash into A at 35, after A's count at 30, closed at 36 on device 0 -> A's sale; no
   shift opened on device 0 after A, so the register's drawer is still A's and the cash is in
   A's money (review R2-M1); listed, as its first end after the close is (#383).

Facts: 20000 + 10000 + 25000 + 0 + 20000 + 15000 + 4000 + 5000 + 3000 = 102000 in 9 tickets.
Reports: A = 10000 + 25000 + 20000 + 5000 + 3000 = 63000 (5), B = 20000 + 0 + 15000 = 35000
(3), stale 0.
"""

import datetime as dt
from typing import Any
from uuid import UUID

from pos_documents import (
    MANAGER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    shift,
    shift_close,
    uid,
)

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import counts_as_ticket, sale_shift_id, shift_report
from tamal_pos_core.shifts import orders_of_open_shifts, payment_shifts

DEV1, DEV3 = UUID(int=21), UUID(int=23)
A = shift(1, close=shift_close(30, counted=158000))
B = shift(2, device_id=DEV1, opened_at=at(20))
STALE = shift(
    4, device_id=DEV3, opened_at=at(-30 * 86400), business_date=A.business_date - dt.timedelta(30)
)
SHIFTS = [A, B, STALE]
UNKNOWN = uid(8, 99)


def _closed(doc: p.Order, t: float, device: int, *more: p.OrderEvent, **changes: Any) -> p.Order:
    closing = event(50 + int(t), "closed", t=t, device=device)
    return edit(
        doc, t, status=p.OrderStatus.closed, closed_at=at(t),
        events=[*doc.events, *more, closing], **changes,
    )  # fmt: skip


def _o(n: int, price: int, *pays: p.Payment, **header: Any) -> p.Order:
    return order([line(1, price)], id=uid(9, n), folio=f"A-{n:04}", payments=pays, **header)


def _day() -> list[p.Order]:
    one = _closed(
        _o(1, 20000, payment(11, 8000, method="cash", t=10, shift_id=A.id),
           payment(12, 12000, t=50, device=1, shift_id=B.id)), 51, 1,
    )  # fmt: skip
    two = _closed(_o(2, 10000, payment(21, 10000, t=20, shift_id=A.id)), 21, 0)
    two = edit(two, 70, payments=[two.payments[0].model_copy(update={"reversal": reversal(70)})])
    three = _closed(_o(3, 20000, payment(31, 20000, method="cash", t=10, shift_id=A.id)), 11, 0)
    three = _closed(
        three, 46, 1, event(2, "reopened", t=40, device=1),
        lines=[*three.lines, line(2, 5000, t=41, device=1)],
        payments=[*three.payments, payment(32, 5000, t=45, device=1, shift_id=B.id)],
        reopen_count=1,
    )  # fmt: skip
    gift = p.Discount(kind=p.DiscountKind.courtesy, reason_code="cortesia", at=at(0), by=MANAGER)
    four = _closed(
        order([line(1, 5000).model_copy(update={"discount": gift})], id=uid(9, 4),
              folio="A-0004"), 40, 0,
    )  # fmt: skip
    five = _closed(
        _o(5, 20000, payment(51, 8000, method="cash", t=10, shift_id=A.id),
           payment(52, 12000, t=50, device=1, shift_id=UNKNOWN)), 51, 1,
    )  # fmt: skip
    six = _closed(_o(6, 15000, payment(61, 15000, t=50, device=1, shift_id=UNKNOWN)), 51, 1)
    seven = _closed(_o(7, 4000, payment(71, 4000, t=-12, shift_id=UNKNOWN)), -10, 0)
    eight = _o(8, 3000, payment(81, 3000, method="cash", t=15, shift_id=A.id))
    nine = edit(
        _o(9, 5000), 15, status=p.OrderStatus.cancelled, cancelled_at=at(15),
        events=[event(65, "cancelled", t=15, device=0)],
    )  # fmt: skip
    nine = _closed(
        nine, 46, 1, event(3, "reopened", t=40, device=1), reopen_count=1,
        payments=[payment(91, 5000, method="cash", t=45, device=1, shift_id=B.id)],
    )  # fmt: skip
    ten = _closed(_o(10, 3000, payment(101, 3000, method="cash", t=35, shift_id=A.id)), 36, 0)
    return [one, two, three, four, five, six, seven, eight, nine, ten]


def _report(s: p.Shift, orders: list[p.Order], shifts: list[p.Shift]) -> p.ShiftReport:
    return shift_report(s, orders, [], location_name="Centro", names={}, shifts=shifts)


def test_the_days_shift_reports_plus_the_exclusion_are_the_days_sales_facts() -> None:
    orders = _day()
    facts = [o for o in orders if o.status is p.OrderStatus.closed and counts_as_ticket(o)]
    assert (sum(o.totals.total for o in facts), len(facts)) == (102000, 9)
    reports = {s.id: _report(s, orders, SHIFTS) for s in SHIFTS}
    a, b, stale = reports[A.id], reports[B.id], reports[STALE.id]
    assert (a.net_sales, a.orders_closed) == (63000, 5)
    assert (b.net_sales, b.orders_closed) == (35000, 3)
    assert (stale.net_sales, stale.orders_closed, stale.courtesies) == (0, 0, 0)
    # the one documented exclusion: no shift of Centro was open when it ended
    excluded = [o for o in facts if sale_shift_id(o, SHIFTS) is None]
    assert [o.id for o in excluded] == [uid(9, 7)]
    sold = sum(r.net_sales for r in reports.values())
    assert sold + sum(o.totals.total for o in excluded) == 102000
    assert sum(r.orders_closed for r in reports.values()) + len(excluded) == len(facts)
    # each sale is in exactly one report
    for o in facts:
        holders = [s.id for s in SHIFTS if _report(s, [o], SHIFTS).orders_closed == 1]
        assert len(holders) == (0 if o in excluded else 1), o.folio
    # A's count stands: what changed after its close is listed, not hidden
    kinds = [(c.kind, c.order_id) for c in a.after_close]
    assert kinds == [
        (p.AfterCloseKind.paid, uid(9, 10)), (p.AfterCloseKind.closed, uid(9, 10)),
        (p.AfterCloseKind.reopened, uid(9, 3)), (p.AfterCloseKind.reopened, uid(9, 9)),
        (p.AfterCloseKind.paid, uid(9, 3)), (p.AfterCloseKind.paid, uid(9, 9)),
        (p.AfterCloseKind.paid, uid(9, 5)), (p.AfterCloseKind.closed, uid(9, 5)),
        (p.AfterCloseKind.refunded, uid(9, 2)),
    ]  # fmt: skip
    # A's cash: 80.00 (1), 200.00 (3), 80.00 (5) and 30.00 (8); the refunded 100.00 was a card;
    # and 10's 30.00, taken after the count, into the register's drawer, still A's (no next
    # shift opened on device 0: review R2-M1), and listed; not 9's 50.00, B's drawer took it
    assert a.expected_cash == 150000 + 8000 + 20000 + 8000 + 3000 + 3000
    assert a.after_close[0].drawer_shift_id == A.id
    assert b.expected_cash == 150000 + 5000
    assert (a.sales_paid_elsewhere, b.paid_not_in_sales) == (
        5000 + 12000 + 5000,
        5000 + 5000,
    )
    card = p.MethodTotal(method=p.PaymentMethod.card, count=1, amount=10000, tips=0)
    assert card in a.by_method


def test_the_days_expected_cash_is_every_peso_of_cash_taken() -> None:
    """Review R2-M1: the day's drawers together expect the floats, every live cash payment
    (amount and tip) into a shift of Centro, and the cash movements (none here): orders 9 and
    10 included, so no peso falls out between a closed shift and the next."""
    orders = _day()
    known = {s.id for s in SHIFTS}
    taken = [
        pay
        for o in orders
        for pay in o.payments
        if pay.method is p.PaymentMethod.cash and pay.reversal is None and pay.shift_id in known
    ]
    cash = sum(pay.amount + pay.tip for pay in taken)
    # 80.00 (1), 200.00 (3), 80.00 (5), 30.00 (8), 50.00 (9), 30.00 (10)
    assert cash == 8000 + 20000 + 8000 + 3000 + 5000 + 3000 == 47000
    expected = sum(_report(s, orders, SHIFTS).expected_cash for s in SHIFTS)
    assert expected == sum(s.opening_float for s in SHIFTS) + cash == 497000


def test_a_tablet_that_starts_mid_shift_lists_no_false_stray() -> None:
    """#380: a tablet that starts at 55 holds the open orders, the orders paid into the open
    shift B, and since v0.10 the closed shifts their payments name (A)."""
    orders = _day()
    open_orders = [o for o in orders if o.status is p.OrderStatus.open]
    held = open_orders + orders_of_open_shifts(orders, [B])
    named = payment_shifts(held, SHIFTS)
    assert [s.id for s in named] == [A.id]
    server = _report(B, orders, SHIFTS)
    tablet = _report(B, held, [B, *named])
    before = _report(B, held, [B])  # v0.9: only the open shifts
    assert [s.payment_id for s in before.stray_payments] == [uid(6, 11), uid(6, 31), uid(6, 81)]
    assert tablet.stray_payments == []
    assert all(s in server.stray_payments for s in tablet.stray_payments)
    # what the tablet holds of B's sales and money is the server's
    for field in ("by_method", "tips", "expected_cash", "paid_not_in_sales"):
        assert getattr(tablet, field) == getattr(server, field), field
