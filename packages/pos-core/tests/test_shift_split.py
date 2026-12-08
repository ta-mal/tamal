"""#358 and #292 (contract v0.9): which shift an order's sale counts in, in centavos.

The rule (contract 03 section 5.5, "Which shift a sale counts in"):

- the sale of an order (its ticket, sales, tax, discounts, courtesies and voids) counts in one
  shift only: the shift of its closing payment, the live payment with the latest `created_at`
  (then the highest id); with no live payment, its latest payment, reversed (since v0.10 as
  they stood when the order first ended: `test_shift_edges.py`);
- an order with no payment at all (a whole courtesy, a cancelled order) counts in the shift of
  its location that was open when it was closed or cancelled: the one opened on the device
  that closed or cancelled it, else the one opened first;
- money stays per payment: each shift's tips, methods and expected cash are its own payments';
  `paid_not_in_sales` and `sales_paid_elsewhere` say how far its sales and its money differ;
- a live payment of the location's order that names no shift of the location is listed in
  `stray_payments` of the location's reports of that business date, and in no number (#292).

Every number is worked out by hand in the comments.
"""

import datetime as dt
from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    MANAGER,
    OTHER_LOC,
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
    void,
)

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import sale_shift_id, shift_report

DEV0, DEV1, DEV2, DEV3 = (UUID(int=20 + n) for n in range(4))
A = shift(1, close=shift_close(30, counted=158000))  # device 0, open from 0 to 30
B = shift(2, device_id=DEV1, opened_at=at(20))  # device 1, open from 20
C = shift(3, device_id=DEV2, opened_by=MANAGER)  # device 2, open from 0
SHIFTS = [A, B, C]
UNKNOWN = uid(8, 99)
"""A shift id no shift of the location has."""


def _report(s: p.Shift, orders: list[p.Order], shifts: list[p.Shift] = SHIFTS) -> p.ShiftReport:
    return shift_report(s, orders, [], location_name="Centro", names={}, shifts=shifts)


def _split() -> tuple[p.Order, p.Order]:
    """200.00 (IVA 20000 - round(20000 / 1.16) = 20000 - 17241 = 2759): 80.00 cash in A at
    second 10, then 120.00 by card in B at second 50, closed at 51. Returns it before B's
    payment (still open) and after."""
    half = order([line(1, 20000)], payments=[payment(1, 8000, method="cash", t=10, shift_id=A.id)])
    paid = edit(
        half,
        51,
        payments=[*half.payments, payment(2, 12000, t=50, device=1, shift_id=B.id)],
        status=p.OrderStatus.closed,
        closed_at=at(51),
    )
    return half, paid


def test_a_split_order_counts_its_sale_once_in_the_shift_of_its_closing_payment() -> None:
    _, paid = _split()
    assert paid.totals.total == 20000 and paid.totals.tax == 2759 and paid.totals.due == 0
    assert sale_shift_id(paid, SHIFTS) == B.id
    a, b = _report(A, [paid]), _report(B, [paid])
    assert (a.orders_closed, a.net_sales, a.tax) == (0, 0, 0)
    assert (b.orders_closed, b.net_sales, b.tax) == (1, 20000, 2759)
    # the day adds to the sale once
    assert a.net_sales + b.net_sales == 20000 and a.tax + b.tax == 2759
    # money stays where it was taken: A's drawer expects its 80.00, B's methods have its 120.00
    assert a.by_method == [p.MethodTotal(method=p.PaymentMethod.cash, count=1, amount=8000, tips=0)]
    assert a.expected_cash == 150000 + 8000 and a.difference == 158000 - 158000
    assert b.by_method == [
        p.MethodTotal(method=p.PaymentMethod.card, count=1, amount=12000, tips=0)
    ]
    assert b.expected_cash == 150000
    # what differs between sales and money, so each report reconciles:
    # A took 80.00 for a sale counted elsewhere; B's sale was paid 80.00 elsewhere
    assert (a.paid_not_in_sales, a.sales_paid_elsewhere) == (8000, 0)
    assert (b.paid_not_in_sales, b.sales_paid_elsewhere) == (0, 8000)
    # B: 120.00 taken = 200.00 sold - 80.00 paid elsewhere + 0 paid for other sales
    assert sum(m.amount for m in b.by_method) == b.net_sales - b.sales_paid_elsewhere


def test_the_first_shifts_report_does_not_change_once_another_shift_closes_the_order() -> None:
    half, paid = _split()
    before = _report(A, [half])
    assert sale_shift_id(half, SHIFTS) is None  # open: no sale counts anywhere yet (v0.10)
    assert (before.orders_closed, before.net_sales, before.paid_not_in_sales) == (0, 0, 8000)
    assert _report(A, [paid]) == before


def test_reversed_in_one_shift_and_paid_again_in_another() -> None:
    """200.00 cash in A at 10, reversed at 15; paid again by card in B at 50, closed at 51."""
    first = payment(1, 20000, method="cash", t=10, shift_id=A.id)
    paid = edit(
        order([line(1, 20000)]),
        51,
        payments=[
            first.model_copy(update={"reversal": reversal(15)}),
            payment(2, 20000, t=50, device=1, shift_id=B.id),
        ],
        status=p.OrderStatus.closed,
        closed_at=at(51),
    )
    a, b = _report(A, [paid]), _report(B, [paid])
    assert (a.net_sales, a.by_method, a.expected_cash, a.paid_not_in_sales) == (0, [], 150000, 0)
    assert (b.net_sales, b.tax, b.orders_closed, b.sales_paid_elsewhere) == (20000, 2759, 1, 0)


def test_the_closing_payment_is_the_latest_live_one_then_the_highest_id() -> None:
    """Since v0.10 the closing payment is the one when the order first ended: a reversal
    after that moves nothing (#377)."""
    doc = order([line(1, 20000)])

    def closed_at(t: float, payments: list[p.Payment]) -> p.Order:
        return _ended(edit(doc, t, payments=payments), p.OrderStatus.closed, t, device=0)

    same_time = [
        payment(1, 10000, t=10, shift_id=A.id),
        payment(2, 10000, t=10, shift_id=C.id),
    ]
    assert sale_shift_id(closed_at(11, same_time), SHIFTS) == C.id  # uid(6, 2) > uid(6, 1)
    later_reversed = [
        payment(1, 10000, t=10, shift_id=A.id),
        payment(2, 10000, t=40, shift_id=C.id).model_copy(update={"reversal": reversal(41)}),
    ]
    assert sale_shift_id(closed_at(42, later_reversed), SHIFTS) == A.id  # reversed by then
    all_reversed = [x.model_copy(update={"reversal": reversal(50)}) for x in later_reversed]
    assert sale_shift_id(closed_at(51, all_reversed), SHIFTS) == C.id
    # reversed after it closed at 42: C's was the closing payment, and stays it
    refunded = [later_reversed[0], later_reversed[1].model_copy(update={"reversal": reversal(60)})]
    assert sale_shift_id(closed_at(42, refunded), SHIFTS) == C.id


def _ended(doc: p.Order, status: p.OrderStatus, t: float, device: int) -> p.Order:
    kind = "closed" if status is p.OrderStatus.closed else "cancelled"
    instant: dict[str, Any] = {"closed_at" if kind == "closed" else "cancelled_at": at(t)}
    return edit(doc, t, status=status, events=[event(1, kind, t=t, device=device)], **instant)


def _courtesy_order(n: int) -> p.Order:
    """50.00 given away whole: total 0, a courtesy of 5000."""
    courtesy = p.Discount(
        kind=p.DiscountKind.courtesy, reason_code="cortesia", at=at(0), by=MANAGER
    )
    return order([line(1, 5000).model_copy(update={"discount": courtesy})], id=uid(9, n))


def test_an_order_with_no_payment_counts_in_the_shift_open_on_the_device_that_ended_it() -> None:
    on_b = _ended(_courtesy_order(1), p.OrderStatus.closed, 40, device=1)
    assert sale_shift_id(on_b, SHIFTS) == B.id
    b = _report(B, [on_b])
    assert (b.orders_closed, b.net_sales, b.courtesies, b.discounts) == (1, 0, 5000, 5000)
    assert _report(C, [on_b]).courtesies == 0 and _report(A, [on_b]).courtesies == 0


def test_with_no_shift_on_that_device_the_one_opened_first() -> None:
    # device 3 has no shift; at 40, B (opened at 20) and C (opened at 0) are open: C
    on_3 = _ended(_courtesy_order(1), p.OrderStatus.closed, 40, device=3)
    assert sale_shift_id(on_3, SHIFTS) == C.id
    # at 25 device 0's own shift A is open (0 to 30): A, though C opened at the same instant
    on_0 = _ended(_courtesy_order(2), p.OrderStatus.closed, 25, device=0)
    assert sale_shift_id(on_0, SHIFTS) == A.id
    # same opening instant and no device match: the lowest id
    twin = shift(4, device_id=UUID(int=30), opened_by=CASHIER)
    assert sale_shift_id(on_3, [twin, C]) == C.id  # uid(8, 3) < uid(8, 4)


def test_a_cancelled_order_with_cooked_voids_and_no_payment_counts_in_its_shift() -> None:
    """70.00 sent to the kitchen, voided at 22 and cancelled at 25 on device 0: in A."""
    cooked = line(1, 7000).model_copy(update={"sent_at": at(5), "void": void(22)})
    doc = _ended(order([cooked]), p.OrderStatus.cancelled, 25, device=0)
    a = _report(A, [doc])
    assert (a.orders_cancelled, a.voids_count, a.voids_amount, a.net_sales) == (1, 1, 7000, 0)
    assert _report(C, [doc]).voids_amount == 0


def test_an_order_with_no_payment_and_no_open_shift_counts_nowhere() -> None:
    late = _ended(_courtesy_order(1), p.OrderStatus.closed, 40, device=0)
    assert sale_shift_id(late, [A]) is None  # A closed at 30
    assert sale_shift_id(_courtesy_order(2), SHIFTS) is None  # still open
    # an order of a business date more than one day before the shift's is not the shift's
    old = late.model_copy(update={"business_date": A.business_date - dt.timedelta(days=2)})
    assert sale_shift_id(old, SHIFTS) is None
    yesterday = late.model_copy(update={"business_date": A.business_date - dt.timedelta(days=1)})
    assert sale_shift_id(yesterday, SHIFTS) == C.id
    # another location's shift never takes it
    elsewhere = C.model_copy(update={"location_id": OTHER_LOC})
    assert sale_shift_id(late, [elsewhere]) is None


def _stray_day() -> list[p.Order]:
    """Payments that name no shift of the location (#292): 90.00 cash live and 30.00 card
    reversed on a Centro order; 40.00 on a Centro order of the day before; 25.00 on another
    location's order. Plus 116.00 paid into A."""
    stray = payment(1, 9000, method="cash", tip=500, t=12, device=1, shift_id=UNKNOWN)
    reversed_stray = payment(2, 3000, t=13, shift_id=UNKNOWN)
    ours = edit(
        order([line(1, 12000)], id=uid(9, 1), folio="A-0007"),
        14,
        payments=[stray, reversed_stray.model_copy(update={"reversal": reversal(14)})],
    )
    before = order(
        [line(1, 4000)],
        id=uid(9, 2),
        business_date=A.business_date - dt.timedelta(days=1),
        payments=[payment(3, 4000, shift_id=UNKNOWN)],
    )
    theirs = order(
        [line(1, 2500)],
        id=uid(9, 3),
        location_id=OTHER_LOC,
        payments=[payment(4, 2500, shift_id=UNKNOWN)],
    )
    paid = edit(
        order([line(1, 11600)], id=uid(9, 4), payments=[payment(5, 11600, shift_id=A.id)]),
        20,
        status=p.OrderStatus.closed,
        closed_at=at(20),
    )
    return [ours, before, theirs, paid]


def test_payments_that_name_no_shift_of_the_location_are_listed_and_in_no_number() -> None:
    orders = _stray_day()
    a = _report(A, orders)
    assert a.stray_payments == [
        p.StrayPayment(
            order_id=uid(9, 1),
            folio="A-0007",
            payment_id=uid(6, 1, 1),
            method=p.PaymentMethod.cash,
            amount=9000,
            tip=500,
            shift_id=UNKNOWN,
        )
    ]
    assert (a.net_sales, a.tips, a.expected_cash) == (11600, 0, 150000)
    assert a.by_method == [
        p.MethodTotal(method=p.PaymentMethod.card, count=1, amount=11600, tips=0)
    ]
    # every report of the location's shifts of that business date lists it
    assert _report(C, orders).stray_payments == a.stray_payments
    # a payment into a shift the caller knows is not a stray
    known = shift(99, device_id=DEV3)
    assert known.id == UNKNOWN
    assert _report(A, orders, [*SHIFTS, known]).stray_payments == []


def test_without_the_other_shifts_a_payment_into_one_reads_as_a_stray() -> None:
    """The caller passes the location's shifts its orders' payments name: the server reads
    them, a tablet has them from its snapshot and pulls."""
    paid_in_c = order([line(1, 5000)], payments=[payment(1, 5000, shift_id=C.id)])
    assert [s.shift_id for s in _report(A, [paid_in_c], [A]).stray_payments] == [C.id]
    assert _report(A, [paid_in_c]).stray_payments == []
