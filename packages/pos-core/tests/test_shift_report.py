"""TM-176: the shift report ('corte de caja') from the documents, in centavos.

Every number below is worked out by hand from the documents of `_day()`, not by the code under
test. What a report counts (contract 03 sections 4 rule 14 and 5.2, "What counts as a void"):

- the orders with a payment (live or reversed) for the shift, of the shift's own location only:
  a payment another location's order points at the shift with is in no number (#292);
- as tickets (closed, cancelled, reopened), every such order except one merged into another
  with no live line and no live payment: it is kept only for its voids (#337);
- sales, tax and discounts of the closed tickets; tips and the methods of the live payments;
- the voids that a station received, of every order of the shift, the merged-away one too.

Every order of this day is paid in one shift. An order paid across shifts, one with no payment,
and payments that name no shift of the location (contract v0.9) are in `test_shift_split.py`.
"""

import datetime as dt
from decimal import Decimal
from functools import partial
from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    LOC,
    MANAGER,
    OTHER_LOC,
    STRANGER,
    WAITER,
    at,
    cash,
    edit,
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
from tamal_pos_core.shift_report import counts_as_ticket, shift_report

S = uid(8, 1)
OTHER_SHIFT = uid(8, 2)
NAMES = {CASHIER: "Ana", MANAGER: "Luis", WAITER: "Pedro"}
_report = partial(shift_report, location_name="Centro", shifts=[shift(2)])
"""The location's other shift (`OTHER_SHIFT`) is known, so a payment into it is no stray."""


def _pay(n: int, amount: int, **fields: Any) -> p.Payment:
    """A payment into the shift under test, unless `shift_id` says another."""
    return payment(n, amount, **({"shift_id": S} | fields))


def _sent(one: p.OrderLine, t: float = 1) -> p.OrderLine:
    return one.model_copy(update={"sent_at": at(t)})


def _courtesy(t: float = 0) -> p.Discount:
    return p.Discount(kind=p.DiscountKind.courtesy, reason_code="cortesia", at=at(t), by=MANAGER)


def _percent(pct: str, t: float = 0) -> p.Discount:
    return p.Discount(
        kind=p.DiscountKind.percent, percent=Decimal(pct), reason_code="promo", at=at(t), by=MANAGER
    )


def _closed(doc: p.Order, t: float = 100) -> p.Order:
    return edit(doc, t, status=p.OrderStatus.closed, closed_at=at(t))


def _day() -> tuple[p.Shift, list[p.Order], list[p.CashMovement]]:
    # A: 116.00 in cash with a 10.00 tip, reopened once; a 50.00 line voided after the kitchen
    # got it (a void of 5000).
    a = order(
        [_sent(line(1, 11600)), _sent(line(2, 5000)).model_copy(update={"void": void(5)})],
        payments=[_pay(1, 11600, method="cash", tip=1000)],
        id=uid(9, 1),
        reopen_count=1,
    )
    # B: 200.00 less 10 % (2000) and a 30.00 courtesy (3000): total 180.00, by card with 20.00.
    # IVA of 18000 = 18000 - round(18000 / 1.16) = 18000 - 15517 = 2483.
    b = order(
        [
            line(1, 20000, device=2).model_copy(update={"discount": _percent("10")}),
            line(2, 3000, device=2).model_copy(update={"discount": _courtesy()}),
        ],
        payments=[_pay(1, 18000, device=2, tip=2000)],
        id=uid(9, 2),
        folio="A-0002",
    )
    # C: cancelled; its 40.00 cash payment was reversed. A ticket, and no money.
    c = order(
        [line(1, 4000, device=3)],
        payments=[
            _pay(1, 4000, device=3, method="cash").model_copy(update={"reversal": reversal(20)})
        ],
        id=uid(9, 3),
        folio="A-0003",
    )
    c = edit(c, 30, status=p.OrderStatus.cancelled, cancelled_at=at(30))
    # D: paid 70.00 by card, emptied (its line voided after the kitchen got it, the card
    # reversed) and merged into another order: kept only for its void (#337), no ticket.
    d = order(
        [_sent(line(1, 7000, device=4)).model_copy(update={"void": void(40, by=MANAGER)})],
        payments=[_pay(1, 7000, device=4).model_copy(update={"reversal": reversal(41)})],
        id=uid(9, 4),
        folio="A-0004",
        merged_into_order_id=uid(9, 99),
    )
    # F: another location's order paying 90.00 cash into this shift (#292): in no number.
    f = order(
        [line(1, 9000, device=5)],
        payments=[_pay(1, 9000, device=5, method="cash")],
        id=uid(9, 5),
        folio="B-0001",
        location_id=OTHER_LOC,
    )
    # G: this location, paid into another shift: not this shift's.
    g = order(
        [line(1, 6000, device=6)],
        payments=[payment(1, 6000, device=6, method="cash", shift_id=OTHER_SHIFT)],
        id=uid(9, 6),
        folio="A-0006",
    )
    orders = [_closed(a), _closed(b), c, _closed(d), _closed(f), _closed(g)]
    movements = [
        cash(1, 10000, kind=p.CashMovementKind.cash_in, t=10),
        cash(2, 3000, kind=p.CashMovementKind.cash_out, t=11),
        cash(3, 50000, kind=p.CashMovementKind.withdrawal, t=12),
        cash(4, -500, kind=p.CashMovementKind.correction, corrects_id=uid(5, 2), t=13,
             authorized_by=MANAGER),
        cash(5, 7777, kind=p.CashMovementKind.cash_in, shift_id=OTHER_SHIFT, t=14),
    ]  # fmt: skip
    closed = shift(1, close=shift_close(200, counted=120000, by=MANAGER))
    return closed, orders, movements


def test_every_number_of_a_closed_shift_in_centavos() -> None:
    the_shift, orders, movements = _day()
    report = _report(the_shift, orders, movements, names=NAMES)
    assert report.shift == the_shift
    assert report.location_name == "Centro"
    assert (report.orders_closed, report.orders_cancelled, report.orders_reopened) == (2, 1, 1)
    assert report.net_sales == 11600 + 18000
    assert report.tax == 1600 + 2483
    assert report.tips == 1000 + 2000
    assert report.discounts == 2000 + 3000
    assert report.courtesies == 3000
    assert (report.voids_count, report.voids_amount) == (2, 5000 + 7000)
    assert report.by_method == [
        p.MethodTotal(method=p.PaymentMethod.cash, count=1, amount=11600, tips=1000),
        p.MethodTotal(method=p.PaymentMethod.card, count=1, amount=18000, tips=2000),
    ]
    assert [m.id for m in report.cash_movements] == [uid(5, n) for n in (1, 2, 3, 4)]
    # 150000 float + 11600 + 1000 cash sale and tip + 10000 in - 3000 out - 50000 withdrawn
    # - 500 correction
    assert report.expected_cash == 119100
    assert (report.counted_cash, report.difference) == (120000, 900)


def test_names_are_the_people_of_the_report_only() -> None:
    the_shift, orders, movements = _day()
    report = _report(the_shift, orders, movements, names=NAMES)
    assert report.cashier_name == "Ana"
    # opened by the cashier, closed by the manager; movements recorded by the cashier and one
    # authorized by the manager. The waiter sold, but a report names no seller; since #1686 it
    # names him as who took a dish off (order A's void).
    assert report.staff_names == {CASHIER: "Ana", MANAGER: "Luis", WAITER: "Pedro"}


def test_an_unknown_cashier_is_a_question_mark_and_is_left_out_of_the_names() -> None:
    the_shift, orders, movements = _day()
    stranger = the_shift.model_copy(update={"opened_by": STRANGER})
    report = _report(stranger, orders, movements, names=NAMES)
    assert report.cashier_name == "?"
    assert STRANGER not in report.staff_names


def test_an_open_shift_has_no_count() -> None:
    the_shift, orders, movements = _day()
    still_open = the_shift.model_copy(update={"status": p.ShiftStatus.open, "close": None})
    report = _report(still_open, orders, movements, names=NAMES)
    assert (report.counted_cash, report.difference) == (None, None)
    assert report.expected_cash == 119100


def test_another_locations_payment_into_the_shift_changes_nothing() -> None:
    """#292: the payment of B's order that names A's shift is in no number of A's report."""
    the_shift, orders, movements = _day()
    without = [o for o in orders if o.location_id == LOC]
    assert len(without) == len(orders) - 1
    with_it = _report(the_shift, orders, movements, names=NAMES)
    alone = _report(the_shift, without, movements, names=NAMES)
    assert with_it == alone


def test_an_emptied_merged_away_order_is_no_ticket_but_a_paid_one_still_is() -> None:
    _, orders, _ = _day()
    by_id = {o.id: o for o in orders}
    emptied = by_id[uid(9, 4)]
    assert not counts_as_ticket(emptied)
    # merged away while a line still counts: a ticket (held in the sales facts, not here)
    live = edit(emptied, 300, lines=[emptied.lines[0].model_copy(update={"void": None})])
    assert counts_as_ticket(live)
    # an emptied order that was never merged away is a ticket, as in the sales facts
    assert counts_as_ticket(emptied.model_copy(update={"merged_into_order_id": None}))


def test_a_report_with_nothing_sold_is_the_float_and_the_movements() -> None:
    the_shift, _, movements = _day()
    report = _report(the_shift, [], movements, names={})
    assert report.net_sales == report.tips == report.voids_amount == 0
    assert report.by_method == []
    assert report.expected_cash == 150000 + 10000 - 3000 - 50000 - 500
    assert report.cashier_name == "?" and report.staff_names == {}


def test_the_business_date_never_matters() -> None:
    """A payment counts in the shift it names, whatever day its order is on."""
    the_shift, orders, movements = _day()
    moved = [o.model_copy(update={"business_date": dt.date(2026, 1, 1)}) for o in orders]
    same = _report(the_shift, moved, movements, names=NAMES)
    assert same.net_sales == 29600 and same.expected_cash == 119100
    assert isinstance(same.shift.id, UUID)
