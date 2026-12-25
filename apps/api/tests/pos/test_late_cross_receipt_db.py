"""#1521 (contract v0.100.0, proposed, recommended default "como-el-corte"), in the database: a
shift A closed before another open shift B's receipt of a waiter's cash reached the closing
tablet lists that cash as left with her. The close lists her payments with their worth
(`HandInLeft.payments`), so what it left is read as A's corte reads it now
(`tamal_pos_core.left_cash.left_by_close`): in the push (`app.pos_push_cross_receipts`, the
`duplicate_hand_in` flag) and in the snapshot's `left_shifts` SQL.

The waiter took two cash payments at the table in A, P1 and P2, `LEFT` each. A manager's receipt
in B of P1 of 150.00 (above its 137.00) takes off only P1; a manager's correction lowering a
receipt the close knew of puts the cash back. C (`following`) receives what the close left.
"""

from uuid import UUID, uuid4

import pytest
from push_rig import at
from shift_rig import SENT, Day
from test_cash_any_shift_db import _open_shift
from test_closed_shift_cash_db import LEFT, _snapshot, _table_sale, day
from test_closed_shift_cash_gaps_db import _closed_days_ago

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResponse

__all__ = ["day"]  # the fixture, shared with the #1487 tests

OVER = 15000
"""B's receipt of P1: 13.00 above it."""


def _ok(answer: PushResponse) -> None:
    assert all(r.code is None for r in answer.results), answer


def _two_sales(day: Day, waiter: UUID) -> tuple[p.Shift, p.Shift, list[p.Payment]]:
    """A (open, the waiter's P1 and P2 charged into it) and B, open at Centro."""
    manager = day.rig.person("manager")
    a = _open_shift(day, manager, -50, 100000)
    sales = [_table_sale(day.rig, day.centro, waiter, a.id) for _ in range(2)]
    _ok(day.rig.push(day.centro, orders=sales, shifts=[a], sent=SENT))
    b = _open_shift(day, day.cashier, 30, 50000)
    _ok(day.rig.push(day.centro, shifts=[b], sent=SENT))
    return a, b, [s.payments[0] for s in sales]


def _close(
    day: Day, a: p.Shift, manager: UUID, waiter: UUID, pays: list[p.Payment], left: int
) -> p.Shift:
    listed = [p.LeftPayment(payment_id=x.id, amount=x.amount) for x in pays]
    close = p.ShiftClose(
        at=at(120), by=manager, counted_cash=a.opening_float, expected_cash=a.opening_float,
        difference=0, opening_float=a.opening_float,
        hand_ins_left=[p.HandInLeft(staff_id=waiter, amount=left, payments=listed)],
    )  # fmt: skip
    closed = a.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(120)}
    )
    _ok(day.rig.push(day.centro, shifts=[closed], sent=SENT))
    return closed


def _cross(
    b: p.Shift, a: p.Shift, waiter: UUID, by: UUID, pay: UUID, amount: int = OVER
) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=b.id, kind=p.CashMovementKind.cash_in, amount=amount,
        reason_code="waiter_hand_in", from_staff_id=waiter, from_shift_id=a.id,
        covers_payment_ids=[pay], created_at=at(100), created_by=by, device_id=b.device_id,
    )  # fmt: skip


def _left(c: p.Shift, a: p.Shift, waiter: UUID, by: UUID, amount: int) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=c.id, kind=p.CashMovementKind.cash_in, amount=amount,
        reason_code="waiter_hand_in", from_staff_id=waiter, from_shift_id=a.id,
        created_at=at(140), created_by=by, device_id=c.device_id,
    )  # fmt: skip


def _flags(day: Day, who: UUID, movement: p.CashMovement) -> list[p.SyncFlag]:
    sessions = [day.rig.session(day.centro, who, at(95))]
    answer = day.rig.push(day.centro, cash=[movement], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == movement.id]
    assert result.outcome.value == "applied", result
    return result.flags


def _following(day: Day) -> p.Shift:
    c = _open_shift(day, day.cashier, 130, 50000)
    _ok(day.rig.push(day.centro, shifts=[c], sent=SENT))
    return c


@pytest.mark.db
def test_a_late_receipt_above_what_it_covers_takes_off_only_that(day: Day) -> None:
    """Reviewer case 1: the close knew of no receipt and left both payments; B's 150.00 receipt
    of P1 leaves P2. C receives P2 with no flag; anything more is a second receipt; and once all
    is received an older shift leaves the snapshot."""
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    a, b, pays = _two_sales(day, waiter)
    closed = _close(day, a, manager, waiter, pays, 2 * LEFT)
    assert _flags(day, manager, _cross(b, closed, waiter, manager, pays[0].id)) == []
    c = _following(day)
    _closed_days_ago(day, closed, 30)
    assert closed.id in {s.id for s in _snapshot(day).left_shifts}
    assert p.SyncFlag.duplicate_hand_in not in _flags(
        day, manager, _left(c, closed, waiter, manager, LEFT)
    )
    assert closed.id not in {s.id for s in _snapshot(day).left_shifts}
    more = _flags(day, manager, _left(c, closed, waiter, manager, OVER - LEFT))
    assert p.SyncFlag.duplicate_hand_in in more


@pytest.mark.db
def test_a_late_receipt_of_cash_already_received_is_the_second_one(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    a, b, pays = _two_sales(day, waiter)
    closed = _close(day, a, manager, waiter, pays, 2 * LEFT)
    c = _following(day)
    got = _flags(day, manager, _left(c, closed, waiter, manager, 2 * LEFT))
    assert p.SyncFlag.duplicate_hand_in not in got
    late = _flags(day, manager, _cross(b, closed, waiter, manager, pays[0].id))
    assert late == [p.SyncFlag.duplicate_hand_in]


@pytest.mark.db
def test_a_correction_lowering_a_known_receipt_puts_the_cash_back(day: Day) -> None:
    """Reviewer case 2: B received P1 (150.00) before the close, which left P2 only; a manager
    lowers that receipt by 50.00, so P1 is 37.00 short and C may receive P2 and that."""
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    a, b, pays = _two_sales(day, waiter)
    cross = _cross(b, a, waiter, day.cashier, pays[0].id)
    assert _flags(day, day.cashier, cross) == []
    closed = _close(day, a, manager, waiter, pays, LEFT)
    lowered = p.CashMovement(
        id=uuid4(), shift_id=b.id, kind=p.CashMovementKind.correction, amount=-5000,
        reason_code="counted_wrong", corrects_id=cross.id, created_at=at(125),
        created_by=manager, device_id=b.device_id,
    )  # fmt: skip
    assert _flags(day, manager, lowered) == []
    c = _following(day)
    _closed_days_ago(day, closed, 30)
    owed = LEFT + 5000 - (OVER - LEFT)
    got = _flags(day, manager, _left(c, closed, waiter, manager, LEFT))
    assert p.SyncFlag.duplicate_hand_in not in got
    assert closed.id in {s.id for s in _snapshot(day).left_shifts}
    rest = _flags(day, manager, _left(c, closed, waiter, manager, owed - LEFT))
    assert p.SyncFlag.duplicate_hand_in not in rest
    assert closed.id not in {s.id for s in _snapshot(day).left_shifts}
    assert p.SyncFlag.duplicate_hand_in in _flags(
        day, manager, _left(c, closed, waiter, manager, 1)
    )


@pytest.mark.db
def test_a_correction_raising_a_receipt_of_cash_already_received_is_flagged(day: Day) -> None:
    """Skeptic review: B received P1 with 100.00 before the close, which left P2 and the 37.00
    P1 fell short of; C received that. A manager's +37.00 correction of B's receipt then takes
    what is left below what C received: the same cash twice, flagged on the correction (the push
    holds only it, so the server reads C's receipt by the shift B's receipt names)."""
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    a, b, pays = _two_sales(day, waiter)
    cross = _cross(b, a, waiter, day.cashier, pays[0].id, amount=10000)
    assert _flags(day, day.cashier, cross) == []
    short = LEFT - 10000
    closed = _close(day, a, manager, waiter, pays, LEFT + short)
    c = _following(day)
    got = _flags(day, manager, _left(c, closed, waiter, manager, LEFT + short))
    assert p.SyncFlag.duplicate_hand_in not in got
    raised = p.CashMovement(
        id=uuid4(), shift_id=b.id, kind=p.CashMovementKind.correction, amount=short,
        reason_code="counted_wrong", corrects_id=cross.id, created_at=at(145),
        created_by=manager, device_id=b.device_id,
    )  # fmt: skip
    assert p.SyncFlag.duplicate_hand_in in _flags(day, manager, raised)


@pytest.mark.db
def test_the_listed_payments_never_ask_more_than_the_close_said(day: Day) -> None:
    """Security review: a close that says it left 1.00 while listing both payments leaves 1.00
    in the snapshot's SQL (and C's receipt of 1.01 is a second one); a close that says more than
    its payments could make is read by what it says."""
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    a, _b, pays = _two_sales(day, waiter)
    closed = _close(day, a, manager, waiter, pays, 100)
    c = _following(day)
    _closed_days_ago(day, closed, 30)
    assert closed.id in {s.id for s in _snapshot(day).left_shifts}
    assert _flags(day, manager, _left(c, closed, waiter, manager, 100)) == []
    assert closed.id not in {s.id for s in _snapshot(day).left_shifts}
    assert p.SyncFlag.duplicate_hand_in in _flags(
        day, manager, _left(c, closed, waiter, manager, 1)
    )
    a2, _b2, pays2 = _two_sales(day, waiter)
    more = _close(day, a2, manager, waiter, pays2, 2 * LEFT + 1)
    _closed_days_ago(day, more, 30)
    assert _flags(day, manager, _left(c, more, waiter, manager, 2 * LEFT)) == []
    assert more.id in {s.id for s in _snapshot(day).left_shifts}
