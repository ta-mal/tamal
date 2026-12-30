"""#1757 (proposed, recommended default "ventas-hoy"; waiter loop r36): a business day's sales,
by hour and by waiter with each one's tips, for a manager's "Ventas de hoy" on the tablet
(`GET /v1/reports/sales`, `group_by` `hour` or `staff`).

The day is the server's `business_date` of each order (the corte's boundary, never a clock), a
bill is a sale once it is closed, its sale is split between waiters by `waiter_sales` and its
tips by `hand_overs.waiter_at`, as each waiter's own "Mi turno" counts them. On a day one shift
sold, the totals are the corte's (`shift_report`). Fixed clocks: `at(seconds)` from 14:00
(UTC-6) on 2026-12-01.

Ana and Beto are waiters.
"""

import datetime as dt
from typing import Any
from uuid import UUID

import pytest
from pos_documents import T0, at, discount, edit, event, line, order, payment, reversal, shift, uid

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.shift_report import shift_report

ANA, BETO, NOBODY = UUID(int=15), UUID(int=16), UUID(int=17)
NAMES = {ANA: "Ana", BETO: "Beto"}
ZONE = "America/Mexico_City"
DAY = T0.date()
SHIFT_ID = shift().id


def _bill(
    n: int,
    price: int,
    *,
    who: UUID,
    closed_t: float | None,
    tip: int = 0,
    paid: int | None = None,
    method: str = "card",
    day: dt.date = DAY,
    **header: Any,
) -> p.Order:
    """Bill `n` at `who`'s table: one dish of `price`, paid at `closed_t` (all of it, or `paid`)
    into the day's shift with `tip`, and closed then; `closed_t` None leaves it open."""
    base: dict[str, Any] = {
        "opened_by": who,
        "assigned_to": who,
        "business_date": day,
        "id": uid(9, n),
        "folio": f"A-{n:04d}",
    } | header
    amount = order([line(n, price)], **base).totals.total if paid is None else paid
    t = 5.0 if closed_t is None else closed_t
    pay = payment(n, amount, t=t, method=method, tip=tip, shift_id=SHIFT_ID)
    pays = [pay.model_copy(update={"created_by": who})]
    if closed_t is None:
        return order([line(n, price)], payments=pays, **base)
    closing = {"status": p.OrderStatus.closed, "closed_at": at(closed_t)}
    ends = [event(n, "closed", t=closed_t, by=who)]
    return order([line(n, price)], payments=pays, events=ends, **(base | closing))


def _day() -> list[p.Order]:
    return [
        _bill(1, 15000, who=ANA, closed_t=10, tip=1500),  # 14:00
        _bill(2, 30000, who=BETO, closed_t=3700, method="cash"),  # 15:01
        _bill(3, 20000, who=ANA, closed_t=3800, tip=2000),  # 15:03
        _bill(4, 10000, who=BETO, closed_t=None, tip=500, paid=4000),  # open, part paid
    ]


def _total(orders: list[p.Order]) -> int:
    return sum(o.totals.total for o in orders)


def test_a_day_by_hour_is_each_hour_s_closed_bills_in_the_location_s_time() -> None:
    a, b, c, _ = _day()
    rows, total = day_sales(_day(), group_by=SalesGroupBy.hour, start=DAY, end=DAY, timezone=ZONE)
    assert [(r.key, r.label, r.net_sales, r.tickets) for r in rows] == [
        ("2026-12-01T14:00", "14:00", a.totals.total, 1),
        ("2026-12-01T15:00", "15:00", b.totals.total + c.totals.total, 2),
    ]
    assert (total.key, total.net_sales, total.tickets) == ("total", _total([a, b, c]), 3)
    assert total.tips == 1500 + 2000 + 500  # the open bill's tip is already earned


def test_a_day_by_waiter_gives_each_one_her_sales_her_bills_and_her_tips() -> None:
    a, b, c, _ = _day()
    rows, total = day_sales(
        _day(), group_by=SalesGroupBy.staff, start=DAY, end=DAY, timezone=ZONE, names=NAMES
    )
    assert [(r.key, r.label, r.net_sales, r.tickets, r.tips) for r in rows] == [
        (str(ANA), "Ana", a.totals.total + c.totals.total, 2, 1500 + 2000),
        (str(BETO), "Beto", b.totals.total, 1, 500),  # the open bill's tip is hers already
    ]
    assert sum(r.net_sales for r in rows) == total.net_sales
    assert sum(r.tips or 0 for r in rows) == total.tips


def test_the_day_is_the_server_s_business_date_never_the_clock() -> None:
    """A bill closed at 04:30 the next morning is still the day's (the server dated it so, the
    cutoff is 05:00): its hour comes after 23:00. One the server dated the day before is not."""
    late = _bill(5, 12000, who=ANA, closed_t=14.5 * 3600)  # 04:30 on 2026-12-02
    yesterday = _bill(6, 99000, who=BETO, closed_t=20, day=DAY - dt.timedelta(days=1))
    rows, total = day_sales(
        [*_day(), late, yesterday], group_by=SalesGroupBy.hour, start=DAY, end=DAY, timezone=ZONE
    )
    assert [r.key for r in rows] == ["2026-12-01T14:00", "2026-12-01T15:00", "2026-12-02T04:00"]
    assert total.net_sales == _total([*_day()[:3], late])


def test_the_totals_of_a_day_one_shift_sold_are_the_corte_s() -> None:
    orders = [*_day(), _bill(7, 8000, who=ANA, closed_t=None, status=p.OrderStatus.cancelled,
                             cancelled_at=at(90))]  # fmt: skip
    report = shift_report(shift(), orders, [], location_name="Centro", names=NAMES, shifts=[])
    _, total = day_sales(orders, group_by=SalesGroupBy.hour, start=DAY, end=DAY, timezone=ZONE)
    assert (total.net_sales, total.tickets, total.tips, total.discounts) == (
        report.net_sales,
        report.orders_closed,
        report.tips,
        report.discounts,
    )
    assert (total.voids_count, total.voids_amount) == (report.voids_count, report.voids_amount)


def test_a_reversed_payment_s_tip_and_a_cancelled_bill_count_for_nobody() -> None:
    a = _bill(8, 15000, who=ANA, closed_t=10, tip=1500)
    gone = a.payments[0].model_copy(update={"reversal": reversal(20)})
    reversed_tip = a.model_copy(update={"payments": [gone], "id": uid(9, 9)})
    rows, total = day_sales(
        [reversed_tip], group_by=SalesGroupBy.staff, start=DAY, end=DAY, timezone=ZONE
    )
    assert total.tips == 0
    assert all((r.tips or 0) == 0 for r in rows)


def test_a_person_with_no_name_reads_as_a_question_mark() -> None:
    rows, _ = day_sales(
        [_bill(10, 5000, who=NOBODY, closed_t=10)],
        group_by=SalesGroupBy.staff,
        start=DAY,
        end=DAY,
        timezone=ZONE,
        names=NAMES,
    )
    assert [(r.key, r.label) for r in rows] == [(str(NOBODY), "?")]


def test_category_is_not_grouped_here() -> None:
    with pytest.raises(ValueError, match="category"):
        day_sales([], group_by=SalesGroupBy.category, start=DAY, end=DAY, timezone=ZONE)


def test_an_empty_day_is_zero() -> None:
    rows, total = day_sales([], group_by=SalesGroupBy.staff, start=DAY, end=DAY, timezone=ZONE)
    assert rows == []
    assert (total.net_sales, total.tickets, total.tips, total.voids_count) == (0, 0, 0, 0)


@pytest.mark.parametrize("method", list(p.PaymentMethod))
def test_every_payment_method_has_a_labelled_sales_row(method: p.PaymentMethod) -> None:
    bill = _bill(1, 18000, who=ANA, closed_t=10, method=method.value)
    rows, total = day_sales(
        [bill], group_by=SalesGroupBy.payment_method, start=DAY, end=DAY, timezone=ZONE
    )
    assert [(r.key, r.net_sales) for r in rows] == [(method.value, total.net_sales)]
    assert rows[0].label.strip()


def test_payment_methods_count_each_bill_once_per_method_and_exclude_tip_and_change() -> None:
    cash = _bill(1, 18000, who=ANA, closed_t=10, method="cash", tip=2000)
    handed = cash.payments[0].model_copy(update={"tendered": 50000, "change": 30000})
    cash = cash.model_copy(update={"payments": [handed]})
    card = _bill(2, 5501, who=BETO, closed_t=20)
    mixed = _bill(3, 16000, who=ANA, closed_t=30)
    mixed = mixed.model_copy(
        update={
            "payments": [
                payment(31, 8000, method="cash"),
                payment(32, 2000),
                payment(33, 6000, tip=900),
            ]
        }
    )
    rows, total = day_sales(
        [cash], group_by=SalesGroupBy.payment_method, start=DAY, end=DAY, timezone=ZONE
    )
    assert [(r.key, r.net_sales, r.tips) for r in rows] == [("cash", 18000, 2000)]
    rows, total = day_sales(
        [cash, card, mixed], group_by=SalesGroupBy.payment_method, start=DAY, end=DAY, timezone=ZONE
    )
    assert [(r.label, r.net_sales, r.tips, r.tickets) for r in rows] == [
        ("Efectivo", 26000, 2000, 2),
        ("Tarjeta", 13501, 900, 2),
    ]
    assert (total.net_sales, total.tips, total.tickets) == (39501, 2900, 3)


def test_only_standing_payments_sell_and_open_bills_only_contribute_tips() -> None:
    reversed_bill = _bill(1, 5500, who=ANA, closed_t=5, tip=400)
    gone = reversed_bill.payments[0].model_copy(update={"reversal": reversal(20)})
    reversed_bill = reversed_bill.model_copy(update={"payments": [gone]})
    qr = _bill(
        2, 1200, who=ANA, closed_t=15, method="qr", tip=123, flags=[p.SyncFlag.device_qr_fact]
    )
    opened = _bill(3, 2000, who=ANA, closed_t=None, paid=1000, tip=300, method="transfer")
    partial = _bill(4, 4000, who=ANA, closed_t=20, paid=2999, method="voucher")
    rows, total = day_sales(
        [reversed_bill, qr, opened, partial],
        group_by=SalesGroupBy.payment_method,
        start=DAY,
        end=DAY,
        timezone=ZONE,
    )
    assert [(r.label, r.net_sales, r.tips, r.tickets) for r in rows] == [
        ("Transferencia", 0, 300, 0),
        ("Vales", 2999, 0, 1),
        ("Sin cobro", 7701, 0, 3),
    ]
    assert (total.net_sales, total.tips, total.tickets) == (10700, 300, 3)


def test_payments_stop_at_the_discounted_bill_total_in_time_order() -> None:
    bill = _bill(1, 9000, who=ANA, closed_t=10)
    bill = bill.model_copy(
        update={"payments": [payment(1, 6000, t=9), payment(2, 5000, method="cash", t=8)]}
    )
    rows, _ = day_sales(
        [bill], group_by=SalesGroupBy.payment_method, start=DAY, end=DAY, timezone=ZONE
    )
    assert [(r.key, r.net_sales) for r in rows] == [("cash", 5000), ("card", 4000)]


def _methods(*bills: p.Order) -> tuple[list[tuple[str, int, int, int | None]], int | None]:
    """(label, sales, tips, tickets) of each row, and the tickets of the total."""
    rows, total = day_sales(
        bills, group_by=SalesGroupBy.payment_method, start=DAY, end=DAY, timezone=ZONE
    )
    assert sum(r.net_sales for r in rows) == total.net_sales
    return [(r.label, r.net_sales, r.tips or 0, r.tickets) for r in rows], total.tickets


def test_a_late_discount_leaves_the_bill_counted_in_each_method_it_used() -> None:
    bill = _bill(1, 17000, who=ANA, closed_t=10)
    pays = [payment(1, 8500, method="cash", t=8), payment(2, 8500, t=9, tip=2000)]
    bill = edit(bill, 20, payments=pays, discount=discount("50", t=20))
    assert _methods(bill) == ([("Efectivo", 8500, 0, 1), ("Tarjeta", 0, 2000, 1)], 1)
    # a reversed payment did not use its method
    gone = pays[1].model_copy(update={"reversal": reversal(30)})
    assert _methods(edit(bill, 30, payments=[pays[0], gone])) == ([("Efectivo", 8500, 0, 1)], 1)
    # nor did a QR in review
    qr = payment(2, 8500, method="qr", t=9)
    flagged = edit(bill, 30, payments=[pays[0], qr], flags=[p.SyncFlag.device_qr_fact])
    assert _methods(flagged) == ([("Efectivo", 8500, 0, 1)], 1)


def test_a_zero_bill_is_unpaid_unless_a_standing_payment_names_a_method() -> None:
    free = p.Discount(kind=p.DiscountKind.courtesy, reason_code="x", at=at(1), by=ANA)
    bill = edit(_bill(1, 8500, who=ANA, closed_t=10), 20, payments=[], discount=free)
    assert bill.totals.total == 0
    assert _methods(bill) == ([("Sin cobro", 0, 0, 1)], 1)
    # paid first, freed later (the contract has no payment of $0)
    early = payment(1, 8500, method="cash", t=9, tip=500)
    assert _methods(edit(bill, 30, payments=[early])) == ([("Efectivo", 0, 500, 1)], 1)
    gone = early.model_copy(update={"reversal": reversal(30)})
    assert _methods(edit(bill, 30, payments=[gone])) == ([("Sin cobro", 0, 0, 1)], 1)
    # a paid bill the same day: the free one adds a ticket and no money
    paid = _bill(2, 4000, who=BETO, closed_t=12)
    assert _methods(bill, paid) == ([("Tarjeta", 4000, 0, 1), ("Sin cobro", 0, 0, 1)], 2)
