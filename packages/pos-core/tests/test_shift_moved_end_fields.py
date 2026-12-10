"""#466 (follow-up of #383): a sale whose end the server first knew only by the order's
`closed_at` or `cancelled_at` (no `closed` or `cancelled` event) is listed in `moved_sales` as
truly as one ended by an event. The server now keeps when it first stored such an end
(`pos_order.end_received_at`, `Receipts.ends`), so the sale at the count is the one it had.

Same world as `test_shift_moved.py`: A (Ana) is device 0's shift, open from 0, closed at 30;
the server stores its close at `COUNT`. B (Beto) is device 1's shift, open from 10.
"""

import datetime as dt
from uuid import UUID

from pos_documents import CASHIER, MANAGER, at, edit, event, line, order, payment, shift, uid
from pos_documents import shift_close as close

from tamal_contracts import pos as p
from tamal_pos_core.moved_sales import Receipts
from tamal_pos_core.shift_report import shift_report

ANA, BETO = CASHIER, MANAGER
A = shift(1, opened_by=ANA, close=close(30, counted=150000))
B = shift(2, device_id=UUID(int=21), opened_at=at(10), opened_by=BETO)
RECEIVED, COUNT, LATE = at(1000), at(2000), at(3000)


def _report(s: p.Shift, orders: list[p.Order], receipts: Receipts) -> p.ShiftReport:
    return shift_report(
        s, orders, [], location_name="Centro", names={ANA: "Ana", BETO: "Beto"},
        shifts=[A, B], receipts=receipts,
    )  # fmt: skip


def _receipts(late: list[UUID], ends: dict[UUID, dt.datetime]) -> Receipts:
    """Every fact in `late` reached the server at `LATE`, after A's count; the rest at
    `RECEIVED`. `ends`: when the server first stored each order's `closed_at` or
    `cancelled_at`."""
    facts = {A.id: RECEIVED, B.id: RECEIVED} | {x: LATE for x in late}
    return Receipts(payments=facts, events=facts, shifts=facts, closes={A.id: COUNT}, ends=ends)


def _closed_at_only(n: int, t: float, *pays: p.Payment) -> p.Order:
    """Order n: 50.00, closed at `t` on device 0 by `closed_at` alone, with `pays`."""
    doc = order([line(n, 5000)], payments=list(pays), id=uid(9, n), folio=f"A-{n:04d}")
    return edit(doc, t, status=p.OrderStatus.closed, closed_at=at(t))


def test_an_end_event_that_arrives_late_is_not_a_false_came_in() -> None:
    """#466 case 1. Order 9 was closed at 20 by `closed_at` alone, paid into Ana's shift, and
    stored before her count: her report counted it. Its own `closed` event arrives after the
    count. The sale never moved: nothing is listed."""
    pay = payment(9, 5000, t=20, shift_id=A.id)
    sale = _closed_at_only(9, 20, pay)
    end = event(9, "closed", t=20, device=0)
    late = edit(sale, 20, events=[end])
    a = _report(A, [late], _receipts([end.id], {sale.id: RECEIVED}))
    assert (a.orders_closed, a.net_sales) == (1, 5000)
    assert a.moved_sales == []


def test_an_earlier_cancel_that_arrives_late_is_listed() -> None:
    """#466 case 2. Order 10 was closed unpaid at 25 on Ana's register by `closed_at` alone and
    stored before her count: Ana's sale (rule 2: the shift open where it ended). After the
    count, Beto's tablet pushes a cancel of it stamped 15: the first end is now Beto's, so the
    sale left Ana's shift, and her report says so."""
    sale = _closed_at_only(10, 25)
    cancel = event(10, "cancelled", t=15, device=1)
    late = edit(sale, 25, events=[cancel])
    a = _report(A, [late], _receipts([cancel.id], {sale.id: RECEIVED}))
    assert a.orders_closed == 0
    assert a.moved_sales == [
        p.MovedSale(
            order_id=sale.id, folio="A-0010", amount=5000, from_shift_id=A.id,
            to_shift_id=B.id, other_cashier_id=BETO,
        )
    ]  # fmt: skip
    b = _report(B, [late], _receipts([cancel.id], {sale.id: RECEIVED}))
    assert b.orders_closed == 1  # B is still open: it lists no move


def test_an_end_by_fields_stored_after_the_count_comes_in_from_no_shift() -> None:
    """Order 11, closed unpaid at 25 by `closed_at` alone (before Ana's close at 30), reaches
    the server only after her count: it was in no report then and is Ana's now."""
    sale = _closed_at_only(11, 25)
    a = _report(A, [sale], _receipts([], {sale.id: LATE}))
    assert a.orders_closed == 1
    assert [(m.order_id, m.from_shift_id, m.to_shift_id) for m in a.moved_sales] == [
        (sale.id, None, A.id)
    ]


def test_a_late_payment_moves_a_sale_ended_by_fields() -> None:
    """Order 12, closed unpaid at 25 by `closed_at` alone and stored before the count, was
    Ana's (rule 2). A payment into Beto's shift arrives after the count and decides: it left."""
    pay = payment(12, 5000, t=25, device=1, shift_id=B.id)
    sale = _closed_at_only(12, 25, pay)
    a = _report(A, [sale], _receipts([pay.id], {sale.id: RECEIVED}))
    assert [(m.from_shift_id, m.to_shift_id) for m in a.moved_sales] == [(A.id, B.id)]
