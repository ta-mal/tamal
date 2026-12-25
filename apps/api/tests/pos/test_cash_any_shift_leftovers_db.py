"""TM-1524 (review leftovers of TM-1511, "cualquier-turno", proposed), in the database.

- A correction of a receipt of another open shift's cash, pushed once the server holds the named
  shift closed, is a manager's: a cashier's is stored and flagged `permission_missing`, and the
  closed corte of the shift it names stays as it was.
- A receipt the server held as not a cashier's covers no payment: a proven redo of it is no
  `duplicate_hand_in` (`app.pos_push_covered`).
"""

from uuid import UUID, uuid4

import pytest
from push_rig import at
from shift_rig import SENT, Day
from test_cash_any_shift_db import _receipt, _report, _two_shifts
from test_closed_shift_cash_db import LEFT, _hand_in, day

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _close(
    day: Day, shift: p.Shift, by: UUID, minute: int, left: list[p.HandInLeft] | None = None
) -> None:
    close = p.ShiftClose(
        at=at(minute), by=by, counted_cash=shift.opening_float,
        expected_cash=shift.opening_float, difference=0, opening_float=shift.opening_float,
        hand_ins_left=left or [],
    )  # fmt: skip
    done = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(minute)}
    )
    answer = day.rig.push(day.centro, shifts=[done], sent=SENT)
    assert all(r.code is None for r in answer.results), answer


@pytest.mark.db
def test_a_cashiers_correction_after_the_named_shift_closed_is_held(day: Day) -> None:
    waiter = day.rig.person("waiter")
    a, b, pay = _two_shifts(day, waiter)
    cross = _receipt(b, waiter, day.cashier, pay.id, a.id)
    sessions = [day.rig.session(day.centro, day.cashier, at(135))]
    (result,) = [
        r
        for r in day.rig.push(day.centro, cash=[cross], sessions=sessions, sent=SENT).results
        if r.id == cross.id
    ]
    assert result.flags == [], result
    _close(day, a, day.rig.person("manager"), 150)
    assert _hand_in(day, a, waiter).pending == 0

    lowered = p.CashMovement(
        id=uuid4(), shift_id=b.id, kind=p.CashMovementKind.correction, amount=-(LEFT // 2),
        reason_code="counted_wrong", corrects_id=cross.id, created_at=at(170),
        created_by=day.cashier, device_id=b.device_id,
    )  # fmt: skip
    sessions = [day.rig.session(day.centro, day.cashier, at(165))]
    answer = day.rig.push(day.centro, cash=[lowered], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == lowered.id]
    assert result.outcome.value == "applied", result
    assert result.flags == [p.SyncFlag.permission_missing], result
    # the closed corte stays as it was; the receiving drawer's count reads its own movement
    assert _hand_in(day, a, waiter).pending == 0
    assert _report(day, b).expected_cash == b.opening_float + LEFT - LEFT // 2


@pytest.mark.db
def test_a_proven_redo_of_a_held_cross_receipt_is_no_duplicate(day: Day) -> None:
    waiter = day.rig.person("waiter")
    a, b, pay = _two_shifts(day, waiter)
    unproven = _receipt(b, waiter, day.cashier, pay.id, a.id)
    (result,) = day.rig.push(day.centro, cash=[unproven], sent=SENT).results
    assert p.SyncFlag.identity_unverified in result.flags

    redo = _receipt(b, waiter, day.cashier, pay.id, a.id)
    sessions = [day.rig.session(day.centro, day.cashier, at(135))]
    answer = day.rig.push(day.centro, cash=[redo], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == redo.id]
    assert result.outcome.value == "applied", result
    assert result.flags == [], result
    assert _hand_in(day, a, waiter).pending == 0


@pytest.mark.db
def test_receiving_again_what_a_late_close_left_is_flagged(day: Day) -> None:
    """#1521, #1522: B received the waiter's cash; A's tablet closed without having pulled that
    receipt (it knew of nothing received elsewhere) and left the cash with her. A's corte says
    where it went, and a manager's receipt of the closed corte's cash is `duplicate_hand_in`."""
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a, b, pay = _two_shifts(day, waiter)
    cross = _receipt(b, waiter, day.cashier, pay.id, a.id)
    sessions = [day.rig.session(day.centro, day.cashier, at(135))]
    day.rig.push(day.centro, cash=[cross], sessions=sessions, sent=SENT)
    late = [p.HandInLeft(staff_id=waiter, amount=LEFT, received_elsewhere=0)]
    _close(day, a, manager, 150, late)
    row = _hand_in(day, a, waiter)
    assert (row.received_elsewhere, row.pending) == (LEFT, 0)

    again = p.CashMovement(
        id=uuid4(), shift_id=b.id, kind=p.CashMovementKind.cash_in, amount=LEFT,
        reason_code="waiter_hand_in", from_staff_id=waiter, from_shift_id=a.id,
        created_at=at(170), created_by=manager, device_id=b.device_id,
    )  # fmt: skip
    sessions = [day.rig.session(day.centro, manager, at(165))]
    answer = day.rig.push(day.centro, cash=[again], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == again.id]
    assert result.outcome.value == "applied", result
    assert result.flags == [p.SyncFlag.duplicate_hand_in], result
