"""#1496 (contract v0.95.0, proposed, recommended default "marcar-y-corregir"), in the database.

- A second receipt of the cash a closed shift left with a waiter is stored, counted in its drawer
  and flagged `duplicate_hand_in`, never refused; the first is not flagged.
- A closed shift older than `LEFT_SHIFTS_DAYS` whose left cash is not all received stays in the
  snapshot (`left_shifts`), and leaves it once all of it is received.
"""

from uuid import uuid4

import psycopg
import pytest
from push_rig import at
from shift_rig import SENT, Day
from test_closed_shift_cash_db import LEFT, _receipt, _shifts, _snapshot, day

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _closed_days_ago(day: Day, closed: p.Shift, days: int) -> None:
    """The rig's day is fixed in the past and `closed_at` is set once: moved with triggers off."""
    with psycopg.connect(day.rig.db_url) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            "update public.pos_shift set closed_at = now() - make_interval(days => %s) "
            "where id = %s",
            (days, closed.id),
        )


@pytest.mark.db
def test_a_second_receipt_of_the_same_cash_is_stored_and_flagged(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    first = _receipt(closed, following, waiter, manager)
    # TM-1527: behind the manager's PIN session, or the first is held and receives nothing
    sessions = [day.rig.session(day.centro, manager, at(135))]
    answer = day.rig.push(day.centro, cash=[first], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == first.id]
    assert result.outcome.value == "applied", result
    assert result.flags == [], result

    second = _receipt(closed, following, waiter, manager)
    (result,) = day.rig.push(day.centro, cash=[second], sent=SENT).results
    assert result.outcome.value == "applied", result
    assert p.SyncFlag.duplicate_hand_in in result.flags
    # both are in the drawer's count: the drawer without the cash corrects its receipt
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{following.id}/report")
    report = p.ShiftReport.model_validate(seen.json())
    assert report.expected_cash == following.opening_float + 2 * LEFT
    flags = {m.id: m.flags for m in report.cash_movements}
    assert p.SyncFlag.duplicate_hand_in in flags[second.id]
    assert p.SyncFlag.duplicate_hand_in not in flags[first.id]


@pytest.mark.db
def test_an_old_closed_shift_stays_in_the_snapshot_while_her_cash_is_owed(day: Day) -> None:
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, following = _shifts(day, manager, waiter)
    _closed_days_ago(day, closed, 30)
    assert closed.id in {s.id for s in _snapshot(day).left_shifts}

    # part of it received (a correction lowered the receipt): still owed, receipt and fix sent
    receipt = _receipt(closed, following, waiter, manager)
    fix = p.CashMovement(
        id=uuid4(), shift_id=following.id, kind=p.CashMovementKind.correction, amount=-3700,
        reason_code="counted_wrong", corrects_id=receipt.id, created_at=at(150),
        created_by=manager, device_id=following.device_id,
    )  # fmt: skip
    # TM-1527: behind the manager's PIN session, or the correction is held and counts for nothing
    sessions = [day.rig.session(day.centro, manager, at(135))]
    day.rig.push(day.centro, cash=[receipt, fix], sessions=sessions, sent=SENT)
    snap = _snapshot(day)
    assert closed.id in {s.id for s in snap.left_shifts}
    assert {receipt.id, fix.id} <= {m.id for m in snap.cash_movements}

    # the rest received (no second receipt of the same cash: it is what was still owed): it
    # leaves the snapshot, being past the reach
    rest = _receipt(closed, following, waiter, manager).model_copy(update={"amount": 3700})
    (result,) = day.rig.push(day.centro, cash=[rest], sent=SENT).results
    assert result.outcome.value == "applied", result
    assert p.SyncFlag.duplicate_hand_in not in result.flags
    assert closed.id not in {s.id for s in _snapshot(day).left_shifts}


@pytest.mark.db
def test_another_locations_receipt_never_pays_off_a_closed_shift_here(day: Day) -> None:
    """Security review: `from_shift_id` has no foreign key, so a device at Polanco can name a
    Centro shift; only Centro's receipts count for Centro's snapshot."""
    manager, waiter = day.rig.person("manager"), day.rig.person("waiter")
    closed, _ = _shifts(day, manager, waiter)
    _closed_days_ago(day, closed, 30)
    elsewhere = _receipt(closed, day.polanco_shift, waiter, manager)
    (result,) = day.rig.push(day.polanco, cash=[elsewhere], sent=SENT).results
    assert result.outcome.value == "applied", result
    # the server holds no such closed shift at Polanco: it left nothing there to receive
    assert p.SyncFlag.duplicate_hand_in in result.flags
    assert closed.id in {s.id for s in _snapshot(day).left_shifts}
