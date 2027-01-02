"""#377, #378, #379 (contract v0.10): a closed shift's report is what its cashier counted, in
centavos.

The rules (contract 03 section 5.5, "Which shift a sale counts in"):

- an order's sale is decided when it first ends (its first `closed` or `cancelled` event): the
  shift of its closing payment then, and a later reopen, refund or payment never moves it; an
  open order that never ended is in no shift's sale yet (#377);
- a payment of a closed shift reversed after its close stays in its money, as counted, and the
  report lists what changed after its close in `after_close` (#377);
- an order with no payment goes to a shift of a business date within one day of its own, on
  either side, preferring the device's own shift, then one of its own business date (#378);
- a payment that names no shift of the location is never the closing payment; with only such
  payments the order goes to the shift open where it ended, like an order with no payment (#379).

Every number is worked out by hand in the comments.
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
    void,
)

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import sale_shift_id, shift_report

DEV1, DEV2, DEV3, DEV4 = (UUID(int=20 + n) for n in range(1, 5))
A = shift(1, close=shift_close(30, counted=158000))  # device 0, open from 0 to 30
B = shift(2, device_id=DEV1, opened_at=at(20))  # device 1, open from 20
C = shift(3, device_id=DEV2, opened_by=MANAGER)  # device 2, open from 0
SHIFTS = [A, B, C]
UNKNOWN = uid(8, 99)
DAY = A.business_date


def _report(s: p.Shift, orders: list[p.Order], shifts: list[p.Shift] = SHIFTS) -> p.ShiftReport:
    return shift_report(s, orders, [], location_name="Centro", names={}, shifts=shifts)


def _closed(doc: p.Order, t: float, device: int, *more: p.OrderEvent, **changes: Any) -> p.Order:
    """`doc` closed at second `t` on `device`, after the events `more`."""
    closing = event(50 + int(t), "closed", t=t, device=device)
    return edit(
        doc, t, status=p.OrderStatus.closed, closed_at=at(t),
        events=[*doc.events, *more, closing], **changes,
    )  # fmt: skip


# #377 ---------------------------------------------------------------------------------------


def _half_with_a_cooked_void() -> p.Order:
    """200.00 to pay and a 50.00 line voided at 8 after the kitchen got it at 5; 80.00 cash
    into A at 10, still open."""
    cooked = line(2, 5000).model_copy(update={"sent_at": at(5), "void": void(8)})
    return order(
        [line(1, 20000), cooked],
        payments=[payment(1, 8000, method="cash", t=10, shift_id=A.id)],
    )


def test_an_open_order_is_in_no_shifts_sale_and_a_closed_shift_keeps_its_report() -> None:
    half = _half_with_a_cooked_void()
    assert half.totals.total == 20000
    assert sale_shift_id(half, SHIFTS) is None  # open: its sale counts nowhere yet
    before = _report(A, [half])
    # A took 80.00 for a sale that is not its own; the void is not A's either
    assert (before.voids_count, before.voids_amount, before.orders_reopened) == (0, 0, 0)
    assert (before.net_sales, before.paid_not_in_sales, before.expected_cash) == (0, 8000, 158000)
    # B takes the other 120.00 by card at 50 and closes it at 51 on device 1
    paid = _closed(
        half, 51, 1, payments=[*half.payments, payment(2, 12000, t=50, device=1, shift_id=B.id)]
    )
    assert sale_shift_id(paid, SHIFTS) == B.id
    assert _report(A, [paid]) == before
    b = _report(B, [paid])
    assert (b.orders_closed, b.net_sales, b.voids_count, b.voids_amount) == (1, 20000, 1, 5000)
    assert (b.sales_paid_elsewhere, b.after_close) == (8000, [])


def _split_closed_in(b: p.Shift) -> p.Order:
    """200.00: 80.00 cash into A at 10, 120.00 card into `b` at 50 on device 1, closed at 51."""
    pays = [
        payment(1, 8000, method="cash", t=10, shift_id=A.id),
        payment(2, 12000, t=50, device=1, shift_id=b.id),
    ]
    return _closed(order([line(1, 20000)], payments=pays), 51, 1)


def test_a_refund_after_the_close_moves_no_sale_and_stays_in_the_counted_money() -> None:
    b_closed = shift(2, device_id=DEV1, opened_at=at(20), close=shift_close(60))
    shifts = [A, b_closed, C]
    paid = _split_closed_in(b_closed)
    a_before, b_before = _report(A, [paid], shifts), _report(b_closed, [paid], shifts)
    assert (b_before.net_sales, b_before.expected_cash) == (20000, 150000)
    # at 70, after B closed at 60, B's 120.00 is given back
    refunded = edit(
        paid, 70, payments=[paid.payments[0], paid.payments[1].model_copy(
            update={"reversal": reversal(70)})],
    )  # fmt: skip
    assert sale_shift_id(refunded, shifts) == b_closed.id  # it does not move into A
    assert _report(A, [refunded], shifts) == a_before
    b = _report(b_closed, [refunded], shifts)
    # B's count had the 120.00 card: it stays in by_method, and the refund is listed
    # #1686: and the reversed payments name it too
    listed = {"after_close", "reversed_payments", "reversed_payments_count"}
    listed.add("reversed_payments_amount")
    # #2168: the closed bill now owes the 120.00 given back (its card says "Falta cobrar")
    listed |= {"owing_orders", "owing_orders_count", "owing_orders_due"}
    assert (b.owing_orders_count, b.owing_orders_due) == (1, 12000)
    assert b.model_dump(exclude=listed) == b_before.model_dump(exclude=listed)
    assert (b.reversed_payments_count, b.reversed_payments_amount) == (1, 12000)
    assert [r.payment_id for r in b.reversed_payments] == [paid.payments[1].id]
    assert b.after_close == [
        p.AfterClose(
            kind=p.AfterCloseKind.refunded, at=at(70), order_id=paid.id, folio=paid.folio,
            payment_id=paid.payments[1].id, amount=12000,
        )
    ]  # fmt: skip


def test_a_refund_before_the_close_is_out_of_the_money_and_not_listed() -> None:
    paid = _split_closed_in(B)  # B is still open
    refunded = edit(
        paid, 55, payments=[paid.payments[0], paid.payments[1].model_copy(
            update={"reversal": reversal(55)})],
    )  # fmt: skip
    b = _report(B, [refunded])
    assert (b.net_sales, b.by_method, b.after_close) == (20000, [], [])


def test_a_reopen_after_the_close_keeps_the_sale_and_is_listed() -> None:
    """200.00 cash into A at 10, closed at 11 on device 0; A closes at 30. Device 1 reopens it
    at 40, adds 50.00 at 41, takes 50.00 by card into B at 45 and closes it at 46."""
    first = _closed(
        order([line(1, 20000)], payments=[payment(1, 20000, method="cash", t=10, shift_id=A.id)]),
        11,
        0,
    )
    before = _report(A, [first])
    assert (before.orders_closed, before.net_sales, before.after_close) == (1, 20000, [])
    again = _closed(
        first, 46, 1, event(2, "reopened", t=40, device=1),
        lines=[*first.lines, line(2, 5000, t=41, device=1)],
        payments=[*first.payments, payment(2, 5000, t=45, device=1, shift_id=B.id)],
        reopen_count=1,
    )  # fmt: skip
    assert sale_shift_id(again, SHIFTS) == A.id  # decided when it first closed, in A
    a = _report(A, [again])
    # A follows the order (as the sales facts do) and says why it changed since its count
    assert (a.orders_closed, a.net_sales, a.orders_reopened) == (1, 25000, 1)
    assert (a.expected_cash, a.sales_paid_elsewhere) == (before.expected_cash, 5000)
    assert a.after_close == [
        p.AfterClose(kind=p.AfterCloseKind.reopened, at=at(40), order_id=first.id,
                     folio=first.folio, amount=0),
        p.AfterClose(kind=p.AfterCloseKind.paid, at=at(45), order_id=first.id,
                     folio=first.folio, payment_id=again.payments[1].id, amount=5000,
                     shift_id=B.id, drawer_shift_id=B.id),
    ]  # fmt: skip
    b = _report(B, [again])
    assert (b.net_sales, b.paid_not_in_sales, b.orders_closed) == (0, 5000, 0)


def _cancelled(doc: p.Order, t: float, device: int) -> p.Order:
    """`doc` cancelled at second `t` on `device`."""
    ending = event(50 + int(t), "cancelled", t=t, device=device)
    return edit(
        doc, t, status=p.OrderStatus.cancelled, cancelled_at=at(t), events=[*doc.events, ending]
    )


def _reopened_and_paid_into_b(doc: p.Order, amount: int, **changes: Any) -> p.Order:
    """Device 1 reopens `doc` at 40, takes `amount` cash into B at 45 and closes it at 46."""
    pay = payment(1, amount, method="cash", t=45, device=1, shift_id=B.id)
    return _closed(
        doc, 46, 1, event(2, "reopened", t=40, device=1),
        payments=[*doc.payments, pay], reopen_count=doc.reopen_count + 1, **changes,
    )  # fmt: skip


def test_an_order_cancelled_unpaid_then_paid_in_another_shift_stays_where_it_first_ended() -> None:
    """50.00 cancelled at 15 on device 0 (A's), with no payment; then reopened, paid 50.00 cash
    into B at 45 and closed. Fixed when it first ended: A keeps the ticket, B keeps the cash."""
    dropped = _cancelled(order([line(1, 5000)]), 15, 0)
    assert sale_shift_id(dropped, SHIFTS) == A.id
    before = _report(A, [dropped])
    assert (before.orders_cancelled, before.orders_closed, before.after_close) == (1, 0, [])
    paid = _reopened_and_paid_into_b(dropped, 5000)
    assert sale_shift_id(paid, SHIFTS) == A.id  # not B: the payment came after the first end
    a = _report(A, [paid])
    assert (a.orders_cancelled, a.orders_closed, a.orders_reopened, a.net_sales) == (0, 1, 1, 5000)
    # A's count stands: the 50.00 is B's cash, so it is paid elsewhere, and both are listed
    assert (a.expected_cash, a.difference, a.by_method) == (150000, 8000, [])
    assert a.sales_paid_elsewhere == 5000
    assert a.after_close == [
        p.AfterClose(kind=p.AfterCloseKind.reopened, at=at(40), order_id=paid.id,
                     folio=paid.folio),
        p.AfterClose(kind=p.AfterCloseKind.paid, at=at(45), order_id=paid.id,
                     folio=paid.folio, payment_id=paid.payments[0].id, amount=5000,
                     shift_id=B.id, drawer_shift_id=B.id),
    ]  # fmt: skip
    b = _report(B, [paid])
    assert (b.orders_closed, b.net_sales, b.paid_not_in_sales) == (0, 0, 5000)
    assert b.expected_cash == 150000 + 5000  # cash is physical: in the drawer that took it
    assert sum(_report(s, [paid]).net_sales for s in SHIFTS) == 5000


def test_a_whole_courtesy_reopened_and_paid_in_another_shift_stays_where_it_first_ended() -> None:
    gift = _closed(_courtesy(1), 15, 0)  # total 0, a courtesy of 5000, in A
    assert sale_shift_id(gift, SHIFTS) == A.id
    paid = _reopened_and_paid_into_b(gift, 3000, lines=[*gift.lines, line(2, 3000, t=41, device=1)])
    assert sale_shift_id(paid, SHIFTS) == A.id
    a = _report(A, [paid])
    assert (a.orders_closed, a.courtesies, a.net_sales, a.sales_paid_elsewhere) == (
        1, 5000, 3000, 3000,
    )  # fmt: skip
    assert [c.kind for c in a.after_close] == [p.AfterCloseKind.reopened, p.AfterCloseKind.paid]
    assert (_report(B, [paid]).net_sales, _report(B, [paid]).paid_not_in_sales) == (0, 3000)


def test_with_no_reopen_a_payment_stamped_after_the_end_is_a_clock_behind() -> None:
    """Closed at 15 on device 0, its only payment stamped 45 into B: no reopen came between,
    so device 1's clock is behind and the payment closed it (the sale is B's). With a reopen
    at 40, a payment stamped at 35 still did; one stamped at 45 did not."""
    behind = _closed(order([line(1, 5000)], payments=[
        payment(1, 5000, t=45, device=1, shift_id=B.id)]), 15, 0)  # fmt: skip
    assert sale_shift_id(behind, SHIFTS) == B.id
    reopen = event(2, "reopened", t=40, device=1)
    before_it = _closed(order([line(1, 5000)], payments=[
        payment(1, 5000, t=35, device=1, shift_id=B.id)], events=[reopen]), 15, 0)  # fmt: skip
    assert sale_shift_id(before_it, SHIFTS) == B.id
    after_it = _closed(order([line(1, 5000)], payments=[
        payment(1, 5000, t=45, device=1, shift_id=B.id)], events=[reopen]), 15, 0)  # fmt: skip
    assert sale_shift_id(after_it, SHIFTS) == A.id


def test_a_payment_into_a_closed_shift_with_no_next_shift_is_in_its_money_and_listed() -> None:
    """3000 cash into A at 35 on device 0, after A's count at 30, closed at 36. No shift opened
    on device 0 after A, so the register's drawer is still A's (review R2-M1, contract 5.5 rule
    3): the cash is in A's money, and A's difference changes by exactly the listed row."""
    counted = _report(A, [])
    assert (counted.expected_cash, counted.difference) == (150000, 8000)
    late = _closed(
        order([line(1, 3000)], payments=[payment(1, 3000, method="cash", t=35, shift_id=A.id)]),
        36,
        0,
    )
    a = _report(A, [late])
    assert (a.net_sales, a.expected_cash, a.difference) == (3000, 153000, 5000)
    cash = p.MethodTotal(method=p.PaymentMethod.cash, count=1, amount=3000, tips=0)
    assert (a.by_method, a.tips, a.paid_not_in_sales, a.sales_paid_elsewhere) == ([cash], 0, 0, 0)
    assert a.after_close == [
        p.AfterClose(kind=p.AfterCloseKind.paid, at=at(35), order_id=late.id, folio=late.folio,
                     payment_id=late.payments[0].id, amount=3000, shift_id=A.id,
                     drawer_shift_id=A.id),
        p.AfterClose(kind=p.AfterCloseKind.closed, at=at(36), order_id=late.id,
                     folio=late.folio),
    ]  # fmt: skip


def test_an_order_paid_before_the_close_and_first_closed_after_it_is_listed() -> None:
    """#383 (1): 50.00 card into A at 25, A counted at 30, the order closed at 40 -> A's sale,
    a ticket A did not have when it was counted, so it is listed."""
    late = _closed(order([line(1, 5000)], payments=[payment(1, 5000, t=25, shift_id=A.id)]), 40, 0)
    a = _report(A, [late])
    assert (a.orders_closed, a.net_sales, a.expected_cash) == (1, 5000, 150000)
    assert a.after_close == [
        p.AfterClose(kind=p.AfterCloseKind.closed, at=at(40), order_id=late.id, folio=late.folio)
    ]


# #378 ---------------------------------------------------------------------------------------


def _courtesy(n: int, **header: Any) -> p.Order:
    """50.00 given away whole: total 0, a courtesy of 5000."""
    gift = p.Discount(kind=p.DiscountKind.courtesy, reason_code="cortesia", at=at(0), by=MANAGER)
    return order([line(1, 5000).model_copy(update={"discount": gift})], id=uid(9, n), **header)


STALE = shift(4, device_id=DEV3, opened_at=at(-30 * 86400), business_date=DAY - dt.timedelta(30))
TODAY = shift(5, device_id=DEV4, opened_at=at(10))


def test_a_shift_left_open_for_days_does_not_take_todays_orders_with_no_payment() -> None:
    gift = _closed(_courtesy(1), 40, 0)  # device 0 has no shift here
    assert sale_shift_id(gift, [STALE, TODAY]) == TODAY.id
    assert _report(STALE, [gift], [STALE, TODAY]).courtesies == 0
    assert _report(TODAY, [gift], [STALE, TODAY]).courtesies == 5000
    # with only the stale shift open, it is in no report (the order list has it)
    assert sale_shift_id(gift, [STALE]) is None
    # a shift two days after the order's business date does not take it either
    later = shift(6, device_id=DEV3, business_date=DAY + dt.timedelta(2))
    assert sale_shift_id(gift, [later]) is None


def test_after_the_device_a_shift_of_the_orders_own_business_date() -> None:
    """A night shift of yesterday opened first and is still open; today's opened after it."""
    night = shift(7, device_id=DEV3, opened_at=at(-3600), business_date=DAY - dt.timedelta(1))
    today_gift = _closed(_courtesy(1), 40, 0)
    assert sale_shift_id(today_gift, [night, TODAY]) == TODAY.id
    yesterday_gift = _closed(_courtesy(2, business_date=DAY - dt.timedelta(1)), 40, 0)
    assert sale_shift_id(yesterday_gift, [night, TODAY]) == night.id
    # the device's own shift still comes first
    assert sale_shift_id(_closed(_courtesy(3), 40, 3), [night, TODAY]) == night.id


# #379 ---------------------------------------------------------------------------------------


def test_a_stray_closing_payment_leaves_the_sale_with_the_last_known_shift() -> None:
    """80.00 cash into A at 10, then 120.00 at 50 into a shift no shift of Centro has; closed
    at 51 on device 1."""
    pays = [
        payment(1, 8000, method="cash", t=10, shift_id=A.id),
        payment(2, 12000, t=50, device=1, shift_id=UNKNOWN),
    ]
    paid = _closed(order([line(1, 20000)], payments=pays), 51, 1)
    assert sale_shift_id(paid, SHIFTS) == A.id
    a = _report(A, [paid])
    assert (a.orders_closed, a.net_sales, a.tax) == (1, 20000, 2759)
    # the stray's 120.00 went into no drawer of Centro: paid elsewhere, and listed
    assert (a.sales_paid_elsewhere, a.paid_not_in_sales) == (12000, 0)
    assert [s.payment_id for s in a.stray_payments] == [pays[1].id]
    assert _report(B, [paid]).net_sales == 0


def test_with_only_stray_payments_the_sale_goes_where_the_order_ended() -> None:
    paid = _closed(
        order([line(1, 20000)], payments=[payment(1, 20000, t=50, device=1, shift_id=UNKNOWN)]),
        51,
        1,
    )
    assert sale_shift_id(paid, SHIFTS) == B.id  # device 1's own shift at 51
    b = _report(B, [paid])
    assert (b.net_sales, b.by_method, b.sales_paid_elsewhere) == (20000, [], 20000)
    assert sum(r.net_sales for r in (_report(s, [paid]) for s in SHIFTS)) == 20000
    # with no shift of the location open then, it is in no report
    assert sale_shift_id(paid, [A]) is None
