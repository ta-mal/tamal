"""#383 cases 2 and 3 (contract v0.16): a sale that moves after a shift's count is listed.

ERMO's decision (2026-12-10, "Show a moved line"): when something the server receives after a
shift's count (a payment from a tablet that was offline, a shift it did not have yet, or an end
from a tablet whose clock is behind) moves a sale out of that shift, the sale moves to the
right shift, and the counted shift's report lists the move (`moved_sales`): "Venta de $50
movida al turno de Beto". The counted cash never changes, and a stray payment never decides
the shift.

Whether it moved is worked out from when the server first stored each fact (`Receipts`, its
own clock): the sale as the server had it when it stored the shift's close, and the sale now.
Times in `at(...)` seconds: device clocks; `RECEIVED`, `COUNT` and `LATE` are server clocks.

A (Ana) is device 0's shift, open from 0, closed at 30 with 1,500.00 counted; the server stores
its close at `COUNT`. B (Beto) is device 1's shift, open from 10.
"""

import datetime as dt
from uuid import UUID

from pos_documents import CASHIER, MANAGER, at, edit, event, line, order, payment, shift, uid
from pos_documents import shift_close as close

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX as MAX
from tamal_pos_core.moved_sales import Receipts
from tamal_pos_core.shift_report import shift_report

ANA, BETO = CASHIER, MANAGER
DEV1 = UUID(int=21)
A = shift(1, opened_by=ANA, close=close(30, counted=150000))
B = shift(2, device_id=DEV1, opened_at=at(10), opened_by=BETO)
RECEIVED, COUNT, LATE = at(1000), at(2000), at(3000)
NAMES = {ANA: "Ana", BETO: "Beto"}


def _report(s: p.Shift, orders: list[p.Order], receipts: Receipts | None) -> p.ShiftReport:
    return shift_report(
        s, orders, [], location_name="Centro", names=NAMES, shifts=[A, B], receipts=receipts
    )


def _receipts(late: list[UUID], closes: dict[UUID, dt.datetime] | None = None) -> Receipts:
    """Every fact in `late` reached the server at `LATE`, after A's count; the rest at
    `RECEIVED`, before it (a fact with no time is taken as stored from the start). A's close
    was stored at `COUNT`."""
    facts = {A.id: RECEIVED, B.id: RECEIVED} | {x: LATE for x in late}
    return Receipts(
        payments=facts, events=facts, shifts=facts, closes={A.id: COUNT, **(closes or {})}
    )


def _sold(n: int, t: float, device: int, *pays: p.Payment, kind: str = "closed") -> p.Order:
    """Order n: 50.00, ended (`kind`) at `t` on `device`, with `pays`."""
    doc = order([line(n, 5000)], payments=list(pays), id=uid(9, n), folio=f"A-{n:04d}")
    end = event(n, kind, t=t, device=device)
    if kind == "closed":
        return edit(doc, t, status=p.OrderStatus.closed, events=[end], closed_at=at(t))
    return edit(doc, t, status=p.OrderStatus.cancelled, events=[end], cancelled_at=at(t))


def test_a_late_payment_into_a_shift_the_server_lacked_moves_the_sale_and_says_where() -> None:
    """The decision's example. At 25 Ana's register closes order 1 (50.00) with a 50.00 card
    payment a tablet took into Beto's shift. Beto's shift reaches the server only after Ana's
    count: at the count the payment was a stray (in no number) and the sale went to the shift
    open on the register that closed it, Ana's. Now the payment decides: Beto's."""
    pay = payment(1, 5000, t=25, device=1, shift_id=B.id)
    sale = _sold(1, 25, 0, pay)
    receipts = _receipts([B.id])
    a = _report(A, [sale], receipts)
    assert a.moved_sales == [
        p.MovedSale(
            order_id=sale.id, folio="A-0001", amount=5000, from_shift_id=A.id,
            to_shift_id=B.id, other_cashier_id=BETO,
        )
    ]  # fmt: skip
    assert a.staff_names[BETO] == "Beto"
    # the sale left Ana's numbers; her counted cash and drawer did not change
    assert (a.orders_closed, a.net_sales) == (0, 0)
    assert (a.expected_cash, a.counted_cash, a.difference) == (150000, 150000, 0)
    assert a.moved_sales_omitted == 0
    b = _report(B, [sale], receipts)
    assert (b.orders_closed, b.net_sales, b.moved_sales) == (1, 5000, [])  # B is still open


def test_a_payment_that_carries_a_shifts_id_does_not_take_its_time() -> None:
    """A device picks the ids: a payment stored before the count may carry the id of Beto's
    shift, stored after it. Each kind keeps its own time, so the move is still listed."""
    pay = payment(1, 5000, t=25, device=1, shift_id=B.id).model_copy(update={"id": B.id})
    sale = _sold(1, 25, 0, pay)
    receipts = Receipts(
        payments={B.id: RECEIVED}, events={}, shifts={A.id: RECEIVED, B.id: LATE},
        closes={A.id: COUNT},
    )  # fmt: skip
    a = _report(A, [sale], receipts)
    assert [(m.from_shift_id, m.to_shift_id) for m in a.moved_sales] == [(A.id, B.id)]


def test_a_late_payment_that_carries_a_known_shifts_id_is_still_late() -> None:
    """The other way round: a payment stored after the count carries the id of Ana's shift,
    stored before it. Read as early, the payment would have decided Beto's at the count and
    nothing would be listed."""
    pay = payment(1, 5000, t=25, device=1, shift_id=B.id).model_copy(update={"id": A.id})
    sale = _sold(1, 25, 0, pay)
    receipts = Receipts(
        payments={A.id: LATE}, events={}, shifts={A.id: RECEIVED, B.id: RECEIVED},
        closes={A.id: COUNT},
    )  # fmt: skip
    a = _report(A, [sale], receipts)
    assert [(m.from_shift_id, m.to_shift_id) for m in a.moved_sales] == [(A.id, B.id)]


def test_a_sale_that_ended_before_the_close_but_arrived_after_the_count_comes_in() -> None:
    """An offline register closed order 7 (unpaid) at 25, before Ana's close at 30, and pushed
    it after her count: it was in no report then and is Ana's now. Order 8, paid into Ana's
    shift at 28, ended at 35, after the close, and arrived late too: `after_close` lists it as
    `closed`, not `moved_sales`."""
    before_close = _sold(7, 25, 0)
    pay = payment(8, 5000, t=28, shift_id=A.id)
    after_close = _sold(8, 35, 0, pay)
    late = [pay.id, *(e.id for o in (before_close, after_close) for e in o.events)]
    a = _report(A, [before_close, after_close], _receipts(late))
    assert (a.orders_closed, a.net_sales) == (2, 10000)
    assert [(m.order_id, m.from_shift_id, m.to_shift_id) for m in a.moved_sales] == [
        (before_close.id, None, A.id)
    ]
    assert [(r.kind, r.order_id) for r in a.after_close] == [
        (p.AfterCloseKind.closed, after_close.id)
    ]


def test_a_payment_that_arrives_after_the_count_moves_the_sale_too() -> None:
    """Beto's shift was known; the payment itself came late (an offline tablet): at the count
    order 1 had no payment and went to Ana's shift, open where it closed."""
    pay = payment(1, 5000, t=25, device=1, shift_id=B.id)
    sale = _sold(1, 25, 0, pay)
    a = _report(A, [sale], _receipts([pay.id]))
    assert [(m.from_shift_id, m.to_shift_id, m.amount) for m in a.moved_sales] == [
        (A.id, B.id, 5000)
    ]


def test_an_end_from_a_tablet_whose_clock_is_behind_moves_the_sale_both_ways() -> None:
    """Both shifts counted (Beto's closes at 40). Order 2, unpaid, was cancelled at 35 on
    Beto's tablet: Beto's sale. After both counts, Ana's register pushes its own cancel of it,
    stamped 25 by a clock behind: the first end is now 25, on Ana's register, so it is Ana's.
    Beto's report says it left; Ana's says it came in."""
    b_closed = B.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close(40), "updated_at": at(40)}
    )
    first = _sold(2, 35, 1, kind="cancelled")
    behind = event(99, "cancelled", t=25, device=0)
    late = edit(first, 40, events=[*first.events, behind])
    receipts = _receipts([behind.id], {B.id: COUNT})
    shifts = [A, b_closed]

    def report(s: p.Shift) -> p.ShiftReport:
        return shift_report(
            s, [late], [], location_name="Centro", names=NAMES, shifts=shifts, receipts=receipts
        )

    a, b = report(A), report(b_closed)
    moved = p.MovedSale(
        order_id=late.id, folio="A-0002", amount=0, from_shift_id=b_closed.id, to_shift_id=A.id,
        other_cashier_id=BETO,
    )  # fmt: skip
    assert a.moved_sales == [moved]
    assert b.moved_sales == [moved.model_copy(update={"other_cashier_id": ANA})]
    assert (a.orders_cancelled, b.orders_cancelled) == (1, 0)


def test_an_end_to_no_shift_says_so() -> None:
    """A clock far behind stamps the cancel before any shift opened: the sale is in no shift
    now (no `to_shift_id`, no cashier)."""
    first = _sold(3, 25, 0, kind="cancelled")
    behind = event(98, "cancelled", t=-500, device=0)
    late = edit(first, 26, events=[*first.events, behind])
    a = _report(A, [late], _receipts([behind.id]))
    assert [(m.from_shift_id, m.to_shift_id, m.other_cashier_id) for m in a.moved_sales] == [
        (A.id, None, None)
    ]


def test_a_sale_from_no_shift_that_comes_in_says_so() -> None:
    """Order 6 closed at -500, before any shift opened, unpaid: in no shift's sale at the
    count. A 50.00 payment into Ana's shift, stamped then by a clock behind, arrives after the
    count and decides it: Ana's report gains the sale and lists where it came from (none)."""
    sale = _sold(6, -500, 0)
    pay = payment(6, 5000, t=-500, shift_id=A.id)
    paid = edit(sale, -500, payments=[pay])
    a = _report(A, [paid], _receipts([pay.id]))
    assert (a.orders_closed, a.net_sales) == (1, 5000)
    assert a.moved_sales == [
        p.MovedSale(
            order_id=paid.id, folio="A-0006", amount=5000, from_shift_id=None, to_shift_id=A.id,
            other_cashier_id=None,
        )
    ]  # fmt: skip


def test_an_order_with_no_end_event_is_never_listed() -> None:
    """Order 9 is closed only by `closed_at` (no end event), paid into Ana's shift: Ana's then
    and now. With no end event there is no receipt time, so it is never listed."""
    pay = payment(9, 5000, t=20, shift_id=A.id)
    doc = order([line(9, 5000)], payments=[pay], id=uid(9, 9), folio="A-0009")
    only_at = edit(doc, 20, status=p.OrderStatus.closed, closed_at=at(20))
    a = _report(A, [only_at], _receipts([]))
    assert (a.orders_closed, a.moved_sales) == (1, [])


def test_nothing_is_listed_when_the_sale_stayed_put() -> None:
    """Order 4 closed at 25 with 50.00 into Ana's shift at 20: a payment into Beto's shift that
    arrives after the count, stamped after the close (a tip left later), does not move it."""
    early = payment(4, 5000, t=20, shift_id=A.id)
    sale = _sold(4, 25, 0, early)
    later = payment(5, 1000, t=45, device=1, shift_id=B.id)
    paid_more = edit(sale, 45, payments=[early, later])
    a = _report(A, [paid_more], _receipts([later.id]))
    assert (a.moved_sales, a.net_sales) == ([], paid_more.totals.total)


def test_a_sale_the_server_had_not_seen_at_the_count_is_not_a_move() -> None:
    """Order 1 and its payment into Beto's shift reach the server together after Ana's count:
    at the count the server had no end of it, so it was in no report; nothing moved."""
    pay = payment(1, 5000, t=25, device=1, shift_id=B.id)
    sale = _sold(1, 25, 0, pay)
    ids = [pay.id, *(e.id for e in sale.events)]
    assert _report(A, [sale], _receipts(ids)).moved_sales == []


def test_a_tablets_own_sum_and_an_open_shift_list_no_moves() -> None:
    """With no receipts (a tablet's own sum) or before the server stored the close, the
    report cannot tell what the count had: it lists nothing."""
    pay = payment(1, 5000, t=25, device=1, shift_id=B.id)
    sale = _sold(1, 25, 0, pay)
    assert _report(A, [sale], None).moved_sales == []
    no_close = Receipts(payments={}, events={}, shifts={B.id: LATE}, closes={})
    assert _report(A, [sale], no_close).moved_sales == []
    a_open = A.model_copy(update={"status": p.ShiftStatus.open, "close": None})
    opened = shift_report(
        a_open, [sale], [], location_name="Centro", names=NAMES, shifts=[a_open, B],
        receipts=_receipts([B.id]),
    )  # fmt: skip
    assert opened.moved_sales == []


def test_moved_sales_keep_the_50_biggest_and_count_the_rest() -> None:
    """60 sales move out of Ana's shift: the 50 biggest are listed, by when they ended."""
    sales = []
    for i in range(MAX + 10):
        pay = payment(100 + i, 1000 + i, t=20 + i / 100, device=1, shift_id=B.id)
        doc = order([line(100 + i, 1000 + i)], payments=[pay], id=uid(9, 100 + i),
                    folio=f"A-{100 + i:04d}")  # fmt: skip
        end = event(100 + i, "closed", t=20 + i / 100, device=0)
        sales.append(edit(doc, 21, status=p.OrderStatus.closed, closed_at=end.at, events=[end]))
    a = _report(A, sales, _receipts([B.id]))
    assert (len(a.moved_sales), a.moved_sales_omitted) == (MAX, 10)
    assert [m.order_id for m in a.moved_sales] == [uid(9, 100 + i) for i in range(10, MAX + 10)]
    assert all(m.amount == 1000 + i + 10 for i, m in enumerate(a.moved_sales))


def test_staff_names_name_only_the_cashiers_of_the_rows_kept() -> None:
    """The 10 smallest of 60 moves go to Carla's shift and are cut by the cap: her name is not
    sent, Beto's is."""
    carla = UUID(int=31)
    c = shift(3, device_id=UUID(int=22), opened_at=at(10), opened_by=carla)
    sales = []
    for i in range(MAX + 10):
        to = c if i < 10 else B
        pay = payment(100 + i, 1000 + i, t=20, device=1, shift_id=to.id)
        doc = order([line(100 + i, 1000 + i)], payments=[pay], id=uid(9, 100 + i))
        end = event(100 + i, "closed", t=20, device=0)
        sales.append(edit(doc, 21, status=p.OrderStatus.closed, closed_at=end.at, events=[end]))
    receipts = Receipts(
        payments={}, events={}, shifts={A.id: RECEIVED, B.id: LATE, c.id: LATE},
        closes={A.id: COUNT},
    )  # fmt: skip
    a = shift_report(
        A, sales, [], location_name="Centro", names=NAMES | {carla: "Carla"},
        shifts=[A, B, c], receipts=receipts,
    )  # fmt: skip
    assert (len(a.moved_sales), a.moved_sales_omitted) == (MAX, 10)
    assert {m.other_cashier_id for m in a.moved_sales} == {BETO}
    assert BETO in a.staff_names and carla not in a.staff_names
