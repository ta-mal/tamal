"""#1859 (proposed, recommended default "mas-vendido"; waiter loop r59): a business day's dishes,
for "Lo más vendido hoy" on a manager's "Ventas de hoy" (`GET /v1/reports/sales`, `group_by`
`item`).

A dish's units are the ones paid for on the day's closed bills: a voided dish, the units a
courtesy freed and the units a dish refund gave back are out, as the corte counts them. Its money
is what those units sold for (`amounts.net`, less what a refund gave back). The rows add up to the
day's "Vendido" less the dish refunds, which the total names (`dish_refunds`), to the centavo.
Most units first, then the most money. Fixed clocks: `at(seconds)` from 14:00 (UTC-6) on
2026-12-01.
"""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID

import pytest
from pos_documents import ITEMS, T0, at, edit, event, line, order, payment, uid, void

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy, SalesRow
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.dish_refund import refund_amount, standing_refunds
from tamal_pos_core.whole_bill import whole_bill_plan

ZONE = "America/Mexico_City"
DAY = T0.date()
MANAGER = UUID(int=13)


def _closed(n: int, lines: list[p.OrderLine], *, t: float = 30, day: dt.date = DAY,
            **header: Any) -> p.Order:  # fmt: skip
    """Bill `n` with `lines`, paid whole by card at `t` (nothing to pay: no payment) and closed
    then."""
    base: dict[str, Any] = {"id": uid(9, n), "folio": f"A-{n:04d}", "business_date": day}
    doc = order(lines, **(base | header))
    pays = [payment(n, doc.totals.total, t=t)] if doc.totals.total > 0 else []
    return edit(
        doc, t, payments=pays, status=p.OrderStatus.closed, closed_at=at(t),
        events=[event(n, "closed", t=t)],
    )  # fmt: skip


def _items(orders: list[p.Order], day: dt.date = DAY) -> tuple[list[SalesRow], SalesRow]:
    return day_sales(orders, group_by=SalesGroupBy.item, start=day, end=day, timezone=ZONE)


def _refund(doc: p.Order, n: int, items: list[tuple[UUID, str]], *, amount: int | None = None,
            t: float = 60) -> p.Order:  # fmt: skip
    """`doc` with a dish refund of `items` on its first payment (the rule's amount, or `amount`:
    #1750, the rule has none for a unit a courtesy freed, so an older tablet's refund of one names
    what it wrote)."""
    asked = [(line_id, D(qty)) for line_id, qty in items]
    worth = refund_amount(doc, asked) if amount is None else amount
    assert worth is not None
    data = p.DishRefundData(
        payment_id=doc.payments[0].id, shift_id=doc.payments[0].shift_id,
        items=[p.RefundItem(line_id=line_id, qty=qty) for line_id, qty in asked],
        amount=worth, tip=0, cycle=doc.reopen_count,
    ).model_dump(mode="json")  # fmt: skip
    ev = event(100 + n, "dish_refunded", t=t, authorized_by=MANAGER)
    return doc.model_copy(update={"events": [*doc.events, ev.model_copy(update={"data": data})]})


def _courtesy(units: int | None) -> p.Discount:
    return p.Discount(kind=p.DiscountKind.courtesy, qty=units, reason_code="cortesia",
                      at=at(10), by=MANAGER)  # fmt: skip


def test_most_units_first_then_the_most_money_and_the_rows_add_up_to_the_day() -> None:
    bills = [
        _closed(1, [line(1, 1000, "3", item=0), line(2, 2000, "2", item=1)]),
        _closed(2, [line(3, 2000, "1", item=1), line(4, 500, "5", item=2)]),
        _closed(3, [line(5, 9000, "1", item=3)]),
    ]
    rows, total = _items(bills)
    assert [(r.key, r.units, r.net_sales) for r in rows] == [
        (str(ITEMS[2]), D("5"), 2500),
        (str(ITEMS[1]), D("3"), 6000),  # 3 units like ITEMS[0], more money
        (str(ITEMS[0]), D("3"), 3000),
        (str(ITEMS[3]), D("1"), 9000),
    ]
    assert [r.label for r in rows] == ["Item 2", "Item 1", "Item 0", "Item 3"]
    assert total.net_sales == sum(o.totals.total for o in bills) == sum(r.net_sales for r in rows)
    assert total.dish_refunds == 0
    by_hour, hour_total = day_sales(
        bills, group_by=SalesGroupBy.hour, start=DAY, end=DAY, timezone=ZONE
    )
    assert by_hour and total.net_sales == hour_total.net_sales
    assert total.tickets == hour_total.tickets == 3


def test_a_refunded_unit_is_out_of_units_and_money_and_the_total_names_what_went_back() -> None:
    coca, quesadilla = uid(2, 1), uid(2, 2)
    bill = _closed(1, [line(1, 3000, "2", item=1), line(2, 4800, "2", item=2)])
    refunded = _refund(bill, 1, [(coca, "1")])
    rows, total = _items([refunded])
    assert [(r.key, r.units, r.net_sales) for r in rows] == [
        (str(ITEMS[2]), D("2"), 9600),
        (str(ITEMS[1]), D("1"), 3000),
    ]
    # the sale stays where it was ("Vendido", the corte's net sales): the total says what went back
    assert total.net_sales == bill.totals.total == 15600
    assert total.dish_refunds == 3000
    assert sum(r.net_sales for r in rows) + total.dish_refunds == total.net_sales
    # a refund whose amount is not the rule's went over: the money went, the dish is not taken
    over = _refund(bill, 2, [(quesadilla, "1")], amount=1)
    rows, total = _items([over])
    assert [(r.key, r.units) for r in rows] == [(str(ITEMS[2]), D("2")), (str(ITEMS[1]), D("2"))]
    assert total.dish_refunds == 0


def test_a_whole_bill_refund_on_two_payments_gives_each_dish_back_once() -> None:
    # #1851: "Devolver toda la cuenta" is one `dish_refunded` per payment, each naming every dish;
    # the rule reads them as one refund, so the dishes go back once, not once per payment.
    coca, taco = uid(2, 1), uid(2, 2)
    doc = order([line(1, 3000, "2", item=1), line(2, 2500, "1", item=2)], id=uid(9, 1),
                folio="A-0001", business_date=DAY)  # fmt: skip
    assert doc.totals.total == 8500
    paid = edit(
        doc, 30, payments=[payment(11, 5000, t=20), payment(12, 3500, t=21)],
        status=p.OrderStatus.closed, closed_at=at(30), events=[event(1, "closed", t=30)],
    )  # fmt: skip
    how = whole_bill_plan(paid)
    assert how is not None and len(how.parts) == 2
    parts = []
    for k, part in enumerate(how.parts):
        data = p.DishRefundData(
            payment_id=UUID(part.payment_id), shift_id=paid.payments[0].shift_id,
            items=[p.RefundItem(line_id=UUID(i), qty=q) for i, q in how.items],
            amount=part.amount, tip=part.tip, cycle=paid.reopen_count, whole_bill_id=uid(8, 1),
        ).model_dump(mode="json")  # fmt: skip
        ev = event(150 + k, "dish_refunded", t=60, authorized_by=MANAGER)
        parts.append(ev.model_copy(update={"data": data}))
    refunded = paid.model_copy(update={"events": [*paid.events, *parts]})
    assert not any(r.over for r in standing_refunds(refunded))
    other = _closed(2, [line(3, 2500, "1", item=2)])
    rows, total = _items([refunded, other])
    assert {str(i) for i, _ in how.items} == {str(coca), str(taco)}
    assert [(r.key, r.units, r.net_sales) for r in rows] == [(str(ITEMS[2]), D("1"), 2500)]
    dated, whole = day_sales(
        [refunded, other],
        group_by=SalesGroupBy.item,
        start=DAY,
        end=DAY,
        timezone=ZONE,
        item_refunds_by_date=True,
    )
    assert [(r.label, r.units, r.net_sales, r.dish_refunds) for r in dated] == [
        ("Item 2", D(1), 5000, 2500),
        ("Item 1", D(0), 6000, 6000),
    ]
    assert whole.dish_refunds == 8500
    assert total.dish_refunds == 8500  # the dishes' worth once, not 17000
    assert sum(r.net_sales for r in rows) + total.dish_refunds == total.net_sales == 11000

    # parts naming 1 of the 2 Cocas ($30.00), $20.00 and $10.00 on the two payments: 1 back, not 2
    one = []
    for k, (pay, amount) in enumerate(zip(paid.payments, (2000, 1000), strict=True)):
        data = p.DishRefundData(
            payment_id=pay.id, shift_id=pay.shift_id, items=[p.RefundItem(line_id=coca, qty=D(1))],
            amount=amount, tip=0, cycle=paid.reopen_count, whole_bill_id=uid(8, 2),
        ).model_dump(mode="json")  # fmt: skip
        ev = event(160 + k, "dish_refunded", t=60, authorized_by=MANAGER)
        one.append(ev.model_copy(update={"data": data}))
    partial = paid.model_copy(update={"events": [*paid.events, *one]})
    assert not any(r.over for r in standing_refunds(partial))
    rows, total = _items([partial])
    assert [(r.key, r.units, r.net_sales) for r in rows] == [
        (str(ITEMS[1]), D("1"), 3000),
        (str(ITEMS[2]), D("1"), 2500),
    ]
    assert total.dish_refunds == 3000


def test_voided_courtesy_and_open_units_are_out() -> None:
    voided = line(1, 5000, "1", item=0).model_copy(update={"void": void(5)})
    half_free = line(2, 4000, "2", item=1).model_copy(update={"discount": _courtesy(1)})
    all_free = line(3, 7000, "1", item=2).model_copy(update={"discount": _courtesy(None)})
    bill = _closed(1, [voided, half_free, all_free, line(4, 1000, "1", item=3)])
    still_open = order([line(5, 1000, "4", item=3)], id=uid(9, 2), folio="A-0002")
    rows, total = _items([bill, still_open])
    assert [(r.key, r.units, r.net_sales) for r in rows] == [
        (str(ITEMS[1]), D("1"), 4000),  # 2 at $40.00, 1 of them free
        (str(ITEMS[3]), D("1"), 1000),
    ]
    assert total.net_sales == bill.totals.total == 5000
    assert sum(r.net_sales for r in rows) == total.net_sales


def test_a_courtesy_bill_a_refund_after_a_courtesy_and_a_replaced_line() -> None:
    """A bill a courtesy freed whole sells no unit; 3 at $10.00 with 1 free and 1 given back
    leave 1 unit and $10.00; a dish replaced before it was sent counts only as its replacement."""
    free_bill = _closed(1, [line(1, 5000, "2", item=0)], discount=_courtesy(None))
    three = line(2, 1000, "3", item=1).model_copy(update={"discount": _courtesy(1)})
    first = line(3, 2000, "1", item=2)
    second = line(4, 2000, "2", item=2, t=5).model_copy(update={"replaces_line_id": first.id})
    bill = _refund(_closed(2, [three, first, second]), 1, [(three.id, "1")])
    rows, total = _items([free_bill, bill])
    assert [(r.key, r.units, r.net_sales) for r in rows] == [
        (str(ITEMS[2]), D("2"), 4000),
        (str(ITEMS[1]), D("1"), 1000),
    ]
    assert total.dish_refunds == 1000
    assert total.net_sales == free_bill.totals.total + bill.totals.total == 6000
    assert sum(r.net_sales for r in rows) + total.dish_refunds == total.net_sales


def test_a_bill_a_100_percent_discount_left_at_zero_sells_no_unit() -> None:
    """A staff meal (the whole bill at 100 %, closed at $0.00 with no payment, #1854) is no sale:
    it adds no unit, so free meals never push paid dishes down the list."""
    staff_meal = p.Discount(kind=p.DiscountKind.percent, percent=D("100"), reason_code="staff",
                            at=at(10), by=MANAGER)  # fmt: skip
    free = _closed(1, [line(1, 5000, "4", item=0)], discount=staff_meal)
    paid = _closed(2, [line(2, 1000, "1", item=1)])
    assert free.totals.total == 0 and not free.payments
    rows, total = _items([free, paid])
    assert [(r.key, r.units, r.net_sales) for r in rows] == [(str(ITEMS[1]), D("1"), 1000)]
    assert total.net_sales == paid.totals.total == 1000


def test_a_sale_before_the_cutoff_counts_toward_the_day_before() -> None:
    """The server dated a bill closed at 1 a.m. by the 05:00 cutoff: it is yesterday's."""
    yesterday = DAY - dt.timedelta(days=1)
    late = _closed(1, [line(1, 2500, "2", item=4)], t=-13 * 3600, day=yesterday)  # 01:00
    today = _closed(2, [line(2, 1500, "1", item=5)], t=60)
    rows, _ = _items([late, today], yesterday)
    assert [(r.key, r.units) for r in rows] == [(str(ITEMS[4]), D("2"))]
    rows, _ = _items([late, today])
    assert [(r.key, r.units) for r in rows] == [(str(ITEMS[5]), D("1"))]


def test_tablet_only_lists_what_remains_of_today_s_bills() -> None:
    yesterday = DAY - dt.timedelta(days=1)
    old = _closed(1, [line(1, 8500, item=1)], t=-86400, day=yesterday)
    today = _closed(2, [line(2, 3000, "2", item=2)])
    bills = [
        _refund(old, 1, [(old.lines[0].id, "1")]),
        _refund(today, 2, [(today.lines[0].id, "1")]),
    ]
    rows, total = _items(bills)
    assert [(r.units, r.net_sales) for r in rows] == [(D(1), 3000)]
    assert (total.net_sales, total.dish_refunds) == (6000, 3000)
    before, old_total = _items(bills, yesterday)
    assert before == []
    assert (old_total.net_sales, old_total.dish_refunds) == (8500, 8500)


def test_returning_a_free_unit_never_removes_another_bill_s_paid_dish() -> None:
    pair = line(1, 3000, "2", item=1).model_copy(update={"discount": _courtesy(1)})
    # #1750: an older tablet's "2 of 2, $30.00" names the free unit, so it is over
    first = _refund(_closed(1, [pair]), 1, [(pair.id, "2")], amount=3000)
    other = _closed(2, [line(2, 3000, item=1)])
    rows, total = day_sales(
        [first, other],
        group_by=SalesGroupBy.item,
        start=DAY,
        end=DAY,
        timezone=ZONE,
        item_refunds_by_date=True,
    )
    # Over, so it has no reliable dish: "Sin platillo", and both bills' paid units stay (#1785).
    assert [(r.label, r.units, r.net_sales, r.dish_refunds) for r in rows[1:]] == [
        ("Sin platillo", D(0), 0, 3000)
    ]
    assert [(r.units, r.net_sales, r.dish_refunds) for r in rows[:1]] == [(D(2), 6000, 0)]
    assert total.dish_refunds == 3000


@pytest.mark.parametrize(
    ("sold_today", "returned", "include_yesterday", "units", "sales", "refunds"),
    [
        (True, 1, False, 1, 9500, 8500),
        (True, 3, False, 1, 9500, 25500),
        (False, 1, True, 0, 8500, 8500),
        (True, 1, True, 1, 18000, 8500),
        (False, 1, False, 0, 0, 8500),
    ],
)
def test_dated_returns_only_remove_units_sold_in_the_period(
    sold_today: bool, returned: int, include_yesterday: bool, units: int, sales: int, refunds: int
) -> None:
    yesterday = DAY - dt.timedelta(days=1)
    dish = line(1, 8500, str(returned), item=1)
    old = _closed(1, [dish], day=yesterday, t=-86400)
    bills = [_refund(old, 1, [(dish.id, str(returned))])]
    if sold_today:
        bills.append(_closed(2, [line(2, 9500, item=1)]))
    rows, total = day_sales(
        bills,
        group_by=SalesGroupBy.item,
        start=yesterday if include_yesterday else DAY,
        end=DAY,
        timezone=ZONE,
        item_refunds_by_date=True,
    )
    assert [(r.units, r.net_sales, r.dish_refunds) for r in rows] == [(D(units), sales, refunds)]
    assert (total.net_sales, total.dish_refunds) == (sales, refunds)


def test_partial_returns_of_an_older_bill_leave_today_s_paid_units_intact() -> None:
    three = line(1, 3000, "3", item=1).model_copy(update={"discount": _courtesy(1)})
    old = _closed(1, [three], day=DAY - dt.timedelta(days=1), t=-86400)
    old = _refund(old, 1, [(three.id, "1")], t=-86000)
    # one paid, one free: an older tablet's $30.00, over since #1750
    old = _refund(old, 2, [(three.id, "2")], amount=3000)
    today = _closed(2, [line(2, 3000, "2", item=1)])
    rows, _ = day_sales(
        [old, today],
        group_by=SalesGroupBy.item,
        start=DAY,
        end=DAY,
        timezone=ZONE,
        item_refunds_by_date=True,
    )
    # #1750: the refund of today is over, so "Sin platillo" takes it and today's 2 stay
    assert [(r.label, r.units, r.net_sales, r.dish_refunds) for r in rows[1:]] == [
        ("Sin platillo", D(0), 0, 3000)
    ]
    assert [(r.units, r.net_sales, r.dish_refunds) for r in rows[:1]] == [(D(2), 6000, 0)]
