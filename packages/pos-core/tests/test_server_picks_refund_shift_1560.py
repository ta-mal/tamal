"""#1560 (proposed, recommended default): the server's receipts, not a device's clock, say when a
closed shift's refund arrived, and which register a stored reversal was made on.

The setup of #1489 (`test_refund_other_register_1489.py`): Pedro's cash at the table is charged
into shift `A` (register 1, device id 20); register 2 (device id 22) runs shift `B`, opened at 5.

1. A reversal's `at` is the clock of the device that made it. A refund register 2's closed shift
   paid back for another drawer whose reversal the server stored after it stored that close
   (`Receipts.reversals`, `Receipts.closes`) still counts there (an offline register pushes its
   close before its orders, so an honest one arrives so too), and the corte lists it after the
   close, so a counted corte never changes silently.
2. A reversal the server holds keeps the device the server first stamped on it (a null stamp
   too): a later push from another device with an earlier `at` replaces the reversal (set once,
   earliest wins) but never its device, and the order is flagged `totals_mismatch`.

Both floats are 1,500.00. Every number is worked out by hand in the comments.
"""

import datetime as dt
from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    MANAGER,
    WAITER,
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
from tamal_pos_core import merge_order
from tamal_pos_core.moved_sales import Receipts
from tamal_pos_core.shift_report import shift_report

REGISTER_1, REGISTER_2 = UUID(int=20), UUID(int=22)
A = shift(1)  # register 1, opened at 0
B = shift(2, device_id=REGISTER_2, opened_at=at(5))  # register 2, opened at 5
B_CLOSED = B.model_copy(
    update={"status": p.ShiftStatus.closed, "close": shift_close(60, by=CASHIER)}
)
SERVER_T0 = dt.datetime(2026, 12, 1, 20, 0, tzinfo=dt.UTC)
"""The server's own clock (one clock for every receipt), apart from the devices'."""


def _server(minutes: float) -> dt.datetime:
    return SERVER_T0 + dt.timedelta(minutes=minutes)


def _paid(i: int, amount: int, back: p.PaymentReversal | None = None) -> p.Order:
    pay = payment(i, amount, method="cash", t=10 + i, device=1, shift_id=A.id)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": True, "reversal": back})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=11 + i, device=1)
    return edit(doc, 11 + i, status=p.OrderStatus.closed, closed_at=at(11 + i), events=[closing])


def _back(t: float, device: UUID | None, by: UUID = CASHIER) -> p.PaymentReversal:
    return reversal(t, by=by, authorized_by=MANAGER, device_id=device)


def _pay_id(i: int) -> UUID:
    return uid(6, i, 1)


def _receipts(reversals: dict[UUID, dt.datetime], close_stored: dt.datetime) -> Receipts:
    return Receipts(
        payments={}, events={}, shifts={}, closes={B.id: close_stored}, reversals=reversals
    )


def _report(one: p.Shift, orders: list[p.Order], receipts: Receipts | None = None) -> p.ShiftReport:
    return shift_report(
        one, orders, [], location_name="Centro", names={}, shifts=[A, B_CLOSED],
        receipts=receipts,
    )  # fmt: skip


def _pending(report: p.ShiftReport) -> int:
    his = [h for h in report.hand_ins if h.staff_id == WAITER]
    return (his[0].pending or 0) if his else 0


# 1. A refund the server stored after the paying shift's close is listed after it ---------------


def test_a_reversal_stored_after_the_close_is_listed_after_it() -> None:
    # register 2's clock dates the refund of Pedro's 100.00 at 40, inside B (5 to 60), and the
    # server stored it 30 minutes after it stored B's close: an honest offline register pushes its
    # close first (cash before orders) and a backdated one looks the same, so B still paid it
    # (1,500.00 - 100.00), but the corte says it arrived after the count. Pedro still has the
    # 100.00 in A, and A expects its float (his cash was never in A's drawer)
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    late = _receipts({_pay_id(1): _server(40)}, close_stored=_server(10))
    in_b = _report(B_CLOSED, [refunded], late)
    assert in_b.expected_cash == 140000
    rows = [(r.kind, r.payment_id, r.amount, r.at) for r in in_b.after_close]
    assert rows == [(p.AfterCloseKind.refunded, _pay_id(1), 10000, at(40))]
    in_a = _report(A, [refunded], late)
    assert (_pending(in_a), in_a.expected_cash, in_a.after_close) == (10000, 150000, [])


def test_a_reversal_stored_by_the_close_is_not_listed() -> None:
    # stored before the close, or in the same push as it (one instant): B paid it before its
    # count, so B expects 1,500.00 - 100.00 and lists nothing after its close
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    for stored in (_server(5), _server(10)):
        report = _report(B_CLOSED, [refunded], _receipts({_pay_id(1): stored}, _server(10)))
        assert (report.expected_cash, report.after_close) == (140000, [])


def test_only_the_late_reversal_is_listed() -> None:
    # 100.00 stored after B's close, 50.00 stored before it: both came out of B (1,500.00 -
    # 150.00); only the 100.00 is listed after the close
    late = _paid(1, 10000, _back(40, REGISTER_2))
    early = _paid(2, 5000, _back(41, REGISTER_2))
    stored = {_pay_id(1): _server(30), _pay_id(2): _server(2)}
    report = _report(B_CLOSED, [late, early], _receipts(stored, close_stored=_server(10)))
    assert report.expected_cash == 135000
    assert [r.payment_id for r in report.after_close] == [_pay_id(1)]


def test_an_open_shift_or_no_receipts_lists_nothing() -> None:
    # B still open: nothing is after its close. A tablet's own sum knows no receipt times (as for
    # `moved_sales`), so it lists nothing either; both still count the refund in B
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    late = _receipts({_pay_id(1): _server(40)}, close_stored=_server(10))
    for report in (_report(B, [refunded], late), _report(B_CLOSED, [refunded])):
        assert (report.expected_cash, report.after_close) == (140000, [])


# 2. A stored reversal keeps the device the server stamped on it ------------------------------


def _stored_reversal(first: p.Order, device: UUID) -> p.Order:
    merged = merge_order(_paid(1, 10000), first, replace(CTX, device_id=device))
    assert merged.document is not None
    return merged.document


def test_an_earlier_reversal_from_another_register_keeps_the_stored_device() -> None:
    # register 1's cashier reverses Pedro's 100.00 at 40 (stored, register 1's); register 2, its
    # clock behind, then pushes its own reversal dated at 30: the earlier one stands (set once),
    # but it stays register 1's, so register 2's drawer never pays it, and a person reviews
    stored = _stored_reversal(_paid(1, 10000, _back(40, None)), REGISTER_1)
    rogue = _paid(1, 10000, _back(30, None, by=MANAGER))
    again = merge_order(stored, rogue, replace(CTX, device_id=REGISTER_2))
    assert again.document is not None
    back = again.document.payments[0].reversal
    assert back is not None and (back.at, back.device_id) == (at(30), REGISTER_1)
    assert p.SyncFlag.totals_mismatch in again.document.flags
    # B (still open) pays no refund of it; A's drawer did (#1485: on A's own register)
    in_b = shift_report(B, [again.document], [], location_name="Centro", names={}, shifts=[A, B])
    assert in_b.expected_cash == 150000


def test_the_same_reversal_sent_back_by_another_register_raises_nothing() -> None:
    # register 2 pulled the order and pushes it back with the reversal it holds: no change
    stored = _stored_reversal(_paid(1, 10000, _back(40, None)), REGISTER_1)
    again = merge_order(stored, stored, replace(CTX, device_id=REGISTER_2))
    assert again.document == stored
    assert p.SyncFlag.totals_mismatch not in stored.flags


def test_a_later_reversal_from_another_register_changes_nothing_but_is_flagged() -> None:
    # register 2's reversal is stored first (at 30, register 2's); register 1's at 40 arrives
    # later: the earlier one stands with its device, and the disagreement is flagged either way
    stored = _stored_reversal(_paid(1, 10000, _back(30, None)), REGISTER_2)
    again = merge_order(stored, _paid(1, 10000, _back(40, None, by=MANAGER)), CTX)
    assert again.document is not None
    back = again.document.payments[0].reversal
    assert back is not None and (back.at, back.device_id) == (at(30), REGISTER_2)
    assert p.SyncFlag.totals_mismatch in again.document.flags


def test_a_reversal_from_before_v0_93_keeps_its_null_stamp() -> None:
    # the server holds a reversal at 40 with no device (before v0.93.0); register 2 pushes an
    # earlier one at 30: it stands, still with no device, so no open shift of register 2 pays it
    # (Pedro paid it back himself, as for any refund with no device), and it is flagged
    old = _paid(1, 10000, _back(40, None))
    again = merge_order(
        old, _paid(1, 10000, _back(30, None, by=MANAGER)), replace(CTX, device_id=REGISTER_2)
    )
    assert again.document is not None
    back = again.document.payments[0].reversal
    assert back is not None and (back.at, back.device_id) == (at(30), None)
    assert p.SyncFlag.totals_mismatch in again.document.flags
    in_b = shift_report(B, [again.document], [], location_name="Centro", names={}, shifts=[A, B])
    assert in_b.expected_cash == 150000
    # the same reversal sent back by a register that pulled it raises nothing
    same = merge_order(old, old, replace(CTX, device_id=REGISTER_2))
    assert same.document is not None
    assert same.document.payments[0].reversal == old.payments[0].reversal
    assert p.SyncFlag.totals_mismatch not in same.document.flags
