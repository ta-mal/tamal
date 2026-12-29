"""#1824 (proposed, recommended default "revertido-no-se-entrega"), in the database: a waiter's
cash at the table that a drawer already received ("Recibir") and that was reversed since.

The drawer that received it holds that cash and gives it back: its expected cash is as without
both, the waiter owes nothing, and its corte says what she handed over of a reversed payment
(`HandIn.reverted`). The same when another open shift received it (`from_shift_id`, #1511): that
drawer gives it back and lists it; the shift it was charged in owes nothing. The receipt and the
reversal may arrive in either order: each case is pushed both ways and ends the same.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO
from push_rig import T0, at
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import LEFT, _table_sale, day

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _open_shift(day: Day, by: UUID, minute: int, float_: int) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=day.centro, business_date=T0.date(),
        opened_at=at(minute), opened_by=by, opening_float=float_,
        status=p.ShiftStatus.open, updated_at=at(minute),
    )  # fmt: skip


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.report_get(day.centro, shift.id)
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


def _hers(day: Day, shift: p.Shift, waiter: UUID) -> tuple[int, int, int] | None:
    """(pending, reverted, received) of her row in the shift's corte; None without one."""
    rows = [h for h in _report(day, shift).hand_ins if h.staff_id == waiter]
    if not rows:
        return None
    (row,) = rows
    return row.pending or 0, row.reverted, row.received


def _receipt(
    into: p.Shift, waiter: UUID, by: UUID, pay: UUID, source: UUID | None
) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=into.id, kind=p.CashMovementKind.cash_in, amount=LEFT,
        reason_code="waiter_hand_in", from_staff_id=waiter, from_shift_id=source,
        covers_payment_ids=[pay], created_at=at(140), created_by=by, device_id=into.device_id,
    )  # fmt: skip


def _reversed(sale: p.Order, by: UUID, manager: UUID) -> p.Order:
    back = p.PaymentReversal(at=at(150), by=by, authorized_by=manager, reason_code="other")
    pay = sale.payments[0].model_copy(update={"reversal": back})
    return edited(sale, payments=[pay], updated_at=at(150))


def _push_both(
    day: Day, receipt: p.CashMovement, reversed_: p.Order, *, receipt_first: bool
) -> None:
    """The receipt (with the cashier's PIN session, as the app pushes it) and the reversal, in
    the order given, each in its own push."""
    sessions = [day.rig.session(day.centro, day.cashier, at(135))]
    for step in ("receipt", "reversal") if receipt_first else ("reversal", "receipt"):
        if step == "receipt":
            answer = day.rig.push(day.centro, cash=[receipt], sessions=sessions, sent=SENT)
        else:
            answer = day.rig.push(day.centro, orders=[reversed_], sent=SENT)
        assert all(r.code is None for r in answer.results), answer


@pytest.mark.db
@pytest.mark.parametrize("receipt_first", [True, False])
def test_her_own_drawer_received_it_then_it_was_reversed(day: Day, receipt_first: bool) -> None:
    # A received her 137.00 at 140 and it was reversed at 150: A expects its float (+137.00
    # received, -137.00 given back), she owes nothing, and A's corte lists the 137.00
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    got = _receipt(a, waiter, day.cashier, sale.payments[0].id, None)
    _push_both(day, got, _reversed(sale, day.cashier, manager), receipt_first=receipt_first)
    assert _report(day, a).expected_cash == a.opening_float
    assert _hers(day, a, waiter) == (0, LEFT, LEFT)


@pytest.mark.db
@pytest.mark.parametrize("receipt_first", [True, False])
def test_another_open_drawer_received_it_then_it_was_reversed(
    day: Day, receipt_first: bool
) -> None:
    # B received her 137.00 charged into A (#1511) and it was reversed: B gives it back (its
    # float), lists it, and receives nothing of hers; A expects its float and she owes nothing
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    b = _open_shift(day, day.cashier, 130, 50000)
    answer = day.rig.push(day.centro, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    cross = _receipt(b, waiter, day.cashier, sale.payments[0].id, a.id)
    _push_both(day, cross, _reversed(sale, day.cashier, manager), receipt_first=receipt_first)
    in_b = _report(day, b)
    assert in_b.expected_cash == b.opening_float
    assert _hers(day, b, waiter) == (0, LEFT, 0)
    assert _report(day, a).expected_cash == a.opening_float
    assert _hers(day, a, waiter) is None


@pytest.mark.db
def test_a_short_or_misnamed_receipt_elsewhere_gives_back_only_what_it_took_in(day: Day) -> None:
    # security review round 1: B's receipt of 1.00 naming her 137.00 payment gives back 1.00,
    # never 137.00; one of 0.01 naming the payment but another person gives back nothing
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    b = _open_shift(day, day.cashier, 130, 50000)
    answer = day.rig.push(day.centro, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    short = _receipt(b, waiter, day.cashier, sale.payments[0].id, a.id).model_copy(
        update={"amount": 100}
    )
    misnamed = _receipt(b, manager, day.cashier, sale.payments[0].id, a.id).model_copy(
        update={"amount": 1}
    )
    sessions = [day.rig.session(day.centro, day.cashier, at(135))]
    answer = day.rig.push(day.centro, cash=[short, misnamed], sessions=sessions, sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(day.centro, orders=[_reversed(sale, day.cashier, manager)], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    assert _report(day, b).expected_cash == b.opening_float + 1
    assert _hers(day, b, waiter) == (0, 100, 0)
    # review round 2: and A asks her for none of it (the rest went back from her hand)
    assert _hers(day, a, waiter) is None
    assert _report(day, a).expected_cash == a.opening_float


@pytest.mark.db
def test_a_receipt_elsewhere_naming_live_cash_on_another_bill_keeps_it(day: Day) -> None:
    # reviews round 4: B's one 137.00 receipt names her two 137.00 payments of two bills charged
    # into A; she handed over only the live one's cash, and the other was reversed since. B's
    # corte reads the live bill too: its cash goes to the live payment first, so B keeps the
    # 137.00 (its float + 137.00) and gives nothing back (before: it gave back 137.00)
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day, manager, -50, 100000)
    gone = _table_sale(day.rig, day.centro, waiter, a.id)
    live = _table_sale(day.rig, day.centro, waiter, a.id)
    answer = day.rig.push(day.centro, orders=[gone, live], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    b = _open_shift(day, day.cashier, 130, 50000)
    answer = day.rig.push(day.centro, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    both = _receipt(b, waiter, day.cashier, gone.payments[0].id, a.id).model_copy(
        update={"covers_payment_ids": [gone.payments[0].id, live.payments[0].id]}
    )
    _push_both(day, both, _reversed(gone, day.cashier, manager), receipt_first=True)
    assert _report(day, b).expected_cash == b.opening_float + LEFT
    assert _hers(day, b, waiter) in (None, (0, 0, 0))
    assert _hers(day, a, waiter) == (0, 0, 0)  # her live cash is B's now, the rest went back
    assert _report(day, a).expected_cash == a.opening_float


@pytest.mark.db
def test_a_backdated_reversal_after_the_receiving_close_never_lowers_it(day: Day) -> None:
    # review round 2: B received her 137.00 and closed at 160 counting it; a reversal dated 150
    # by its device reaches the server after B's close: B's stored close stands
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    b = _open_shift(day, day.cashier, 130, 50000)
    answer = day.rig.push(day.centro, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    cross = _receipt(b, waiter, day.cashier, sale.payments[0].id, a.id)
    sessions = [day.rig.session(day.centro, day.cashier, at(135))]
    answer = day.rig.push(day.centro, cash=[cross], sessions=sessions, sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    close = p.ShiftClose(
        at=at(160), by=day.cashier, counted_cash=50000 + LEFT, expected_cash=50000 + LEFT,
        difference=0, opening_float=b.opening_float,
    )  # fmt: skip
    done = b.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(160)}
    )
    answer = day.rig.push(day.centro, shifts=[done], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(day.centro, orders=[_reversed(sale, day.cashier, manager)], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    assert _report(day, b).expected_cash == b.opening_float + LEFT
    assert _hers(day, b, waiter) is None
