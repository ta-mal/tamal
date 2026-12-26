"""TM-1527 (security review of #1525), in the database: a correction of a receipt of the cash a
closed shift left with a waiter (#1487, `from_shift_id`, no `covers_payment_ids`).

- It is a manager's, as the receipt is: a cashier's is stored and flagged `permission_missing`,
  never refused, and the closed corte stays as it was (`HandIn.received_after_close`, `pending`).
  The receiving drawer still counts it (it is its movement).
- The snapshot's `left_shifts` SQL leaves such a held correction out too, so it does not keep an
  old closed shift owed.
"""

from uuid import UUID, uuid4

import pytest
from push_rig import at
from shift_rig import SENT, Day
from test_closed_shift_cash_db import LEFT, _hand_in, _receipt, _shifts, _snapshot, day
from test_closed_shift_cash_gaps_db import _closed_days_ago

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _fix(of: p.CashMovement, amount: int, by: UUID) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=of.shift_id, kind=p.CashMovementKind.correction, amount=amount,
        reason_code="counted_wrong", corrects_id=of.id, created_at=at(150), created_by=by,
        device_id=of.device_id,
    )  # fmt: skip


def _push(day: Day, *cash: p.CashMovement) -> dict[UUID, PushResult]:
    """Push the movements, each behind a PIN session of its maker on the tablet."""
    sessions = [day.rig.session(day.centro, who, at(135)) for who in {m.created_by for m in cash}]
    answer = day.rig.push(day.centro, cash=list(cash), sessions=sessions, sent=SENT)
    results = {r.id: r for r in answer.results if r.id in {m.id for m in cash}}
    assert all(r.outcome.value == "applied" for r in results.values()), answer
    return results


@pytest.mark.db
def test_a_cashiers_correction_of_a_left_cash_receipt_is_held(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    receipt = _receipt(closed, following, waiter, manager)
    assert _push(day, receipt)[receipt.id].flags == []

    lowered = _fix(receipt, -3700, day.cashier)
    assert _push(day, lowered)[lowered.id].flags == [p.SyncFlag.permission_missing]
    # the closed corte stays as it was: all of it received after the close
    after = _hand_in(day, closed, waiter)
    assert (after.pending, after.received_after_close) == (0, LEFT)
    # the receiving drawer counts it, flagged for a manager
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{following.id}/report")
    report = p.ShiftReport.model_validate(seen.json())
    assert report.expected_cash == following.opening_float + LEFT - 3700


@pytest.mark.db
def test_a_managers_correction_of_a_left_cash_receipt_counts(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    receipt = _receipt(closed, following, waiter, manager)
    fixed = _fix(receipt, -3700, manager)
    assert _push(day, receipt, fixed)[fixed.id].flags == []
    after = _hand_in(day, closed, waiter)
    assert (after.pending, after.received_after_close) == (3700, LEFT - 3700)


@pytest.mark.db
def test_a_held_receipt_receives_nothing_and_a_managers_redo_is_no_duplicate(day: Day) -> None:
    """Review round 1: a receipt held as not a manager's is read as a held correction is."""
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    first = _receipt(closed, following, waiter, day.cashier)
    assert _push(day, first)[first.id].flags == [p.SyncFlag.permission_missing]
    held = _hand_in(day, closed, waiter)
    assert (held.pending, held.received_after_close) == (LEFT, 0)
    # a manager receives it: no second receipt (`app.pos_push_left_received` leaves it out)
    redo = _receipt(closed, following, waiter, manager)
    assert _push(day, redo)[redo.id].flags == []
    after = _hand_in(day, closed, waiter)
    assert (after.pending, after.received_after_close) == (0, LEFT)
    # both are in the drawer's count; the held one waits for a manager to look at it
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{following.id}/report")
    report = p.ShiftReport.model_validate(seen.json())
    assert report.expected_cash == following.opening_float + 2 * LEFT


@pytest.mark.db
def test_a_held_correction_keeps_no_old_closed_shift_in_the_snapshot(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    _closed_days_ago(day, closed, 30)
    receipt = _receipt(closed, following, waiter, manager)
    assert _push(day, receipt)[receipt.id].flags == []
    lowered = _fix(receipt, -3700, day.cashier)
    assert _push(day, lowered)[lowered.id].flags == [p.SyncFlag.permission_missing]
    # all of it received: past the reach, it leaves the snapshot
    assert closed.id not in {s.id for s in _snapshot(day).left_shifts}


@pytest.mark.db
def test_a_held_receipt_keeps_an_old_closed_shift_in_the_snapshot(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    _closed_days_ago(day, closed, 30)
    cashiers = _receipt(closed, following, waiter, day.cashier)
    assert _push(day, cashiers)[cashiers.id].flags == [p.SyncFlag.permission_missing]
    assert closed.id in {s.id for s in _snapshot(day).left_shifts}
