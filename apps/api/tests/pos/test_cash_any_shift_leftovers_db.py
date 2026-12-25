"""TM-1524 (review leftovers of TM-1511, "cualquier-turno", proposed), in the database.

- A correction of a receipt of another open shift's cash, pushed once the server holds the named
  shift closed, is a manager's: a cashier's is stored and flagged `permission_missing`, and the
  closed corte of the shift it names stays as it was.
- A receipt the server held as not a cashier's covers no payment: a proven redo of it is no
  `duplicate_hand_in` (`app.pos_push_covered`).
- A correction of a receipt the server does not hold is a manager's (security review).
- TM-1522: the corte says how much of a waiter's cash another drawer received.
"""

from uuid import UUID, uuid4

import pytest
from push_rig import at
from shift_rig import SENT, Day
from test_cash_any_shift_db import _receipt, _report, _two_shifts
from test_closed_shift_cash_db import LEFT, _hand_in, day

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _close(day: Day, shift: p.Shift, by: UUID, minute: int) -> None:
    close = p.ShiftClose(
        at=at(minute), by=by, counted_cash=shift.opening_float,
        expected_cash=shift.opening_float, difference=0, opening_float=shift.opening_float,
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
def test_the_corte_says_what_another_drawer_received(day: Day) -> None:
    """#1522: B received the waiter's cash charged into A; A's corte says so."""
    waiter = day.rig.person("waiter")
    a, b, pay = _two_shifts(day, waiter)
    cross = _receipt(b, waiter, day.cashier, pay.id, a.id)
    sessions = [day.rig.session(day.centro, day.cashier, at(135))]
    day.rig.push(day.centro, cash=[cross], sessions=sessions, sent=SENT)
    row = _hand_in(day, a, waiter)
    assert (row.received, row.received_elsewhere, row.pending) == (0, LEFT, 0)


@pytest.mark.db
def test_a_cashiers_correction_of_a_receipt_the_server_lacks_is_held(day: Day) -> None:
    """Security review: a correction pushed before the receipt it corrects (or of one the
    server never had) is a manager's, stored and flagged."""
    waiter = day.rig.person("waiter")
    a, b, pay = _two_shifts(day, waiter)
    cross = _receipt(b, waiter, day.cashier, pay.id, a.id)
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


@pytest.mark.db
def test_a_correction_of_a_receipt_refused_in_the_same_push_is_held(day: Day) -> None:
    """Security review: a receipt the server refuses (another location's shift) vouches for no
    cashier's correction sent after it in the same push."""
    waiter = day.rig.person("waiter")
    _, b, pay = _two_shifts(day, waiter)
    fake = _receipt(b, waiter, day.cashier, pay.id, day.polanco_shift.id)
    lowered = p.CashMovement(
        id=uuid4(), shift_id=b.id, kind=p.CashMovementKind.correction, amount=-(LEFT // 2),
        reason_code="counted_wrong", corrects_id=fake.id, created_at=at(170),
        created_by=day.cashier, device_id=b.device_id,
    )  # fmt: skip
    sessions = [day.rig.session(day.centro, day.cashier, at(165))]
    answer = day.rig.push(day.centro, cash=[fake, lowered], sessions=sessions, sent=SENT)
    results = {r.id: r for r in answer.results}
    assert results[fake.id].outcome.value == "rejected", results[fake.id]
    assert results[lowered.id].outcome.value == "applied", results[lowered.id]
    assert results[lowered.id].flags == [p.SyncFlag.permission_missing], results[lowered.id]
