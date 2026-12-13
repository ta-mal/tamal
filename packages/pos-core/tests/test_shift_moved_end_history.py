"""#476 (follow-up of #466): a sale whose end is only the order's `closed_at` or `cancelled_at`
is rebuilt at the count with those columns as the server had them then, not as they are now.
The server keeps each change of an order's status, `closed_at` and `cancelled_at` with when it
stored it (`pos_order.end_history`, `Receipts.end_columns`).

Same world as `test_shift_moved_end_fields.py`: A (Ana) is device 0's shift, open from 0, closed
at 30; the server stores its close at `COUNT`. B (Beto) is device 1's shift, open from 10.
Order 20 is paid half into B at 12 and half into A at 22: closed at 25 its closing payment is
A's (the latest taken by then), closed at 15 it is B's.
"""

import datetime as dt
from uuid import UUID

from pos_documents import CASHIER, MANAGER, at, edit, line, order, payment, shift, uid
from pos_documents import shift_close as close

from tamal_contracts import pos as p
from tamal_pos_core.moved_sales import Receipts, StoredEnd
from tamal_pos_core.shift_report import shift_report

ANA, BETO = CASHIER, MANAGER
A = shift(1, opened_by=ANA, close=close(30, counted=150000))
B = shift(2, device_id=UUID(int=21), opened_at=at(10), opened_by=BETO)
RECEIVED, BEFORE_COUNT, COUNT, LATE = at(1000), at(1500), at(2000), at(3000)
CLOSED, CANCELLED = p.OrderStatus.closed, p.OrderStatus.cancelled
INTO_B = payment(1, 2500, t=12, device=1, shift_id=B.id)
INTO_A = payment(2, 2500, t=22, shift_id=A.id)


def _report(s: p.Shift, orders: list[p.Order], receipts: Receipts) -> p.ShiftReport:
    return shift_report(
        s, orders, [], location_name="Centro", names={ANA: "Ana", BETO: "Beto"},
        shifts=[A, B], receipts=receipts,
    )  # fmt: skip


def _receipts(order_id: UUID, *history: StoredEnd) -> Receipts:
    """Every payment and shift reached the server at `RECEIVED`, before A's count; the order's
    end columns were stored as `history` says (first at `RECEIVED` when it is empty)."""
    facts = {A.id: RECEIVED, B.id: RECEIVED, INTO_B.id: RECEIVED, INTO_A.id: RECEIVED}
    first = history[0].received if history else RECEIVED
    return Receipts(
        payments=facts, events=facts, shifts=facts, closes={A.id: COUNT},
        ends={order_id: first}, end_columns={order_id: list(history)},
    )  # fmt: skip


def _ended(n: int, status: p.OrderStatus, t: float) -> p.Order:
    """Order n: 50.00 on device 0, paid into B at 12 and into A at 22, ended at `t` by its
    columns alone (no end event)."""
    doc = order([line(n, 5000)], payments=[INTO_B, INTO_A], id=uid(9, n), folio=f"A-{n:04d}")
    if status is CANCELLED:
        return edit(doc, t, status=status, cancelled_at=at(t))
    return edit(doc, t, status=status, closed_at=at(t))


def _stored(received: dt.datetime, status: p.OrderStatus, t: float) -> StoredEnd:
    closed, cancelled = (at(t), None) if status is CLOSED else (None, at(t))
    return StoredEnd(received=received, status=status, closed_at=closed, cancelled_at=cancelled)


def test_an_earlier_closed_at_pushed_after_the_count_is_listed() -> None:
    """The issue's case. Ana's tablet closes order 20 at 25 with `closed_at` only, stored before
    her count: her sale (its closing payment is A's). After the count another tablet pushes the
    same order closed at 15, with no end event; the merge keeps the earlier time, so the sale
    is Beto's now. Before #476 the count read 15 too, and nothing was listed."""
    now = _ended(20, CLOSED, 15)
    receipts = _receipts(now.id, _stored(RECEIVED, CLOSED, 25), _stored(LATE, CLOSED, 15))
    a = _report(A, [now], receipts)
    assert a.orders_closed == 0
    assert a.moved_sales == [
        p.MovedSale(
            order_id=now.id, folio="A-0020", amount=5000, from_shift_id=A.id,
            to_shift_id=B.id, other_cashier_id=BETO,
        )
    ]  # fmt: skip
    # The same change stored before the count: the server had 15 when Ana counted, so the sale
    # was Beto's then and is now, and nothing is listed (keeping only the first end's time
    # would list a false "left").
    then = _receipts(now.id, _stored(RECEIVED, CLOSED, 25), _stored(BEFORE_COUNT, CLOSED, 15))
    assert _report(A, [now], then).moved_sales == []


def test_of_two_overlapping_pushes_the_one_that_wrote_last_is_read() -> None:
    """Two tablets push order 21 at once. The push that began later (closed at 15) writes
    first; the one that began earlier (closed at 25) waits for the row and writes over it, so
    its entry comes last with the earlier `received`, and the row holds 25. Both were stored
    before the count, and Ana's tablet had 25 then as now: no sale moved. Reading the entry with
    the latest `received` (15, Beto's) would list a "came in" that never happened."""
    now = _ended(21, CLOSED, 25)
    receipts = _receipts(now.id, _stored(BEFORE_COUNT, CLOSED, 15), _stored(RECEIVED, CLOSED, 25))
    a = _report(A, [now], receipts)
    assert (a.orders_closed, a.moved_sales) == (1, [])


def test_an_entry_written_after_one_received_past_the_count_is_past_it_too() -> None:
    """Order 23: closed at 25 before the count (Ana's); a push that began after the count wrote
    20; then one that began before the count but waited for the row wrote 15. That last write
    came after one stored past the count, so it was stored past the count too: the count had
    25 (Ana's), the row has 15 now (Beto's), and the sale is listed as gone to B. Reading every
    entry with `received` by the count would take 15 and list nothing."""
    now = _ended(23, CLOSED, 15)
    receipts = _receipts(
        now.id, _stored(RECEIVED, CLOSED, 25), _stored(LATE, CLOSED, 20),
        _stored(BEFORE_COUNT, CLOSED, 15),
    )  # fmt: skip
    a = _report(A, [now], receipts)
    assert [(m.from_shift_id, m.to_shift_id) for m in a.moved_sales] == [(A.id, B.id)]
    assert a.orders_closed == 0


def test_a_cancel_after_the_count_replaces_the_close_it_had() -> None:
    """Order 22 closed at 25 by its columns before the count (Ana's), then stored cancelled at
    15 after it (in a real order a reopen comes between, since a close beats a cancel within one
    `reopen_count`; the history keeps only the three columns): the sale left A for B, as the
    cancel is now its first end."""
    now = _ended(22, CANCELLED, 15)
    receipts = _receipts(now.id, _stored(RECEIVED, CLOSED, 25), _stored(LATE, CANCELLED, 15))
    a = _report(A, [now], receipts)
    assert [(m.from_shift_id, m.to_shift_id, m.amount) for m in a.moved_sales] == [(A.id, B.id, 0)]
