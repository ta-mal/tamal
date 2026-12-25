"""#1502 (contract v0.96.0, proposed, recommended default "dar-por-perdido"), in the database.

- A manager's write-off of the cash a closed shift left with a waiter is stored as its own cash
  movement (`write_off`), moves no drawer, and the closed corte shows it as written off.
- One by a person who may not reopen is stored and flagged `permission_missing`, never refused.
- A closed shift older than `LEFT_SHIFTS_DAYS` whose left cash is all written off leaves the
  snapshot; a write-off of cash already received is flagged `duplicate_hand_in`.
"""

from uuid import UUID, uuid4

import pytest
from push_rig import at
from shift_rig import SENT, Day
from test_closed_shift_cash_db import LEFT, _receipt, _shifts, _snapshot, day
from test_closed_shift_cash_gaps_db import _closed_days_ago

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _write_off(
    closed: p.Shift, into: p.Shift, waiter: UUID, by: UUID, amount: int = LEFT
) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=into.id, kind=p.CashMovementKind.write_off, amount=amount,
        reason_code="write_off_left", from_staff_id=waiter, from_shift_id=closed.id,
        created_at=at(140), created_by=by, device_id=into.device_id,
    )  # fmt: skip


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    return p.ShiftReport.model_validate(seen.json())


@pytest.mark.db
def test_a_write_off_is_stored_in_no_drawer_and_the_corte_shows_it(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    off = _write_off(closed, following, waiter, manager)
    (result,) = day.rig.push(day.centro, cash=[off], sent=SENT).results
    assert result.outcome.value == "applied", result
    # the rig's pushes carry no PIN session, so `identity_unverified` is not this test's
    assert {p.SyncFlag.permission_missing, p.SyncFlag.duplicate_hand_in}.isdisjoint(result.flags)
    now = _report(day, following)
    assert now.expected_cash == following.opening_float
    assert [m.kind for m in now.cash_movements] == [p.CashMovementKind.write_off]
    [mine] = [h for h in _report(day, closed).hand_ins if h.staff_id == waiter]
    assert (mine.pending, mine.received_after_close, mine.written_off) == (0, 0, LEFT)


@pytest.mark.db
def test_a_write_off_by_someone_who_may_not_reopen_is_stored_and_flagged(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    cashier = day.rig.person("cashier")
    closed, following = _shifts(day, manager, waiter)
    off = _write_off(closed, following, waiter, cashier)
    (result,) = day.rig.push(day.centro, cash=[off], sent=SENT).results
    assert result.outcome.value == "applied", result
    assert p.SyncFlag.permission_missing in result.flags


@pytest.mark.db
def test_an_old_closed_shift_all_written_off_leaves_the_snapshot(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    _closed_days_ago(day, closed, 30)
    part = _receipt(closed, following, waiter, manager).model_copy(update={"amount": 3700})
    day.rig.push(day.centro, cash=[part], sent=SENT)
    assert closed.id in {s.id for s in _snapshot(day).left_shifts}
    off = _write_off(closed, following, waiter, manager, LEFT - 3700)
    (result,) = day.rig.push(day.centro, cash=[off], sent=SENT).results
    assert p.SyncFlag.duplicate_hand_in not in result.flags
    assert closed.id not in {s.id for s in _snapshot(day).left_shifts}
    # cash already accounted for, written off again: stored and flagged
    again = _write_off(closed, following, waiter, manager, 100)
    (result,) = day.rig.push(day.centro, cash=[again], sent=SENT).results
    assert result.outcome.value == "applied", result
    assert p.SyncFlag.duplicate_hand_in in result.flags
