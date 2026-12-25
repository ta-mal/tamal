"""#1521, #1522 (follow-ups of #1511, "cualquier-turno", proposed): a waiter's cash charged into a
shift and received in another open shift's drawer (`is_cross_receipt`).

- #1522: the corte of the shift it was charged in says how much of her cash other drawers
  received (`HandIn.received_elsewhere`), so `amount + tips` reads as received + received
  elsewhere + pending.
- #1521: a close made on a tablet that had not pulled such a receipt yet lists that cash as left
  with her. The close now says what other drawers had received as it knew it
  (`HandInLeft.received_elsewhere`); what they received above that is not left with her
  (`left_by_close`), so a later receipt of the closed corte's cash above the rest is
  `duplicate_hand_in`, and the shift is no longer owed once the rest is received.

Shifts and builders as in `test_cash_any_shift_1511`: `OLD` (8-1) is where Ana's tablet charged
130.00, `NEW` (8-2) the drawer that received it.
"""

from dataclasses import replace

from pos_documents import DEVICE0, MANAGER, WAITER, at, shift, shift_close, uid
from test_cash_any_shift_1511 import (
    KNOWS,
    NEW,
    OLD,
    _fix,
    _paid,
    _pay_id,
    _receipt,
    _report,
)
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import StoredDocuments, merge_cash_movement, merge_push
from tamal_pos_core.shifts import left_owed
from tamal_pos_core.table_cash import cross_received_of, left_by_close, received_elsewhere_of

HELD = [SyncFlag.permission_missing]


def _closed(left: int, known: int | None) -> p.Shift:
    """`OLD` closed at second 60 by a manager, leaving `left` with Ana, knowing `known` of what
    other drawers received of her cash (None: a close from before v0.99.0)."""
    gone = p.HandInLeft(staff_id=WAITER, amount=left, received_elsewhere=known)
    close = shift_close(60, 150000, by=MANAGER).model_copy(update={"hand_ins_left": [gone]})
    return shift(1, t=60, close=close)


def _left_receipt(n: int, amount: int, *, t: float = 70) -> p.CashMovement:
    """The next shift receives what `OLD`'s close left with Ana (a manager's PIN, #1487)."""
    return p.CashMovement(
        id=uid(7, n), shift_id=NEW.id, kind=p.CashMovementKind.cash_in, amount=amount,
        reason_code="waiter_hand_in", from_staff_id=WAITER, from_shift_id=OLD.id,
        created_at=at(t), created_by=MANAGER, device_id=DEVICE0,
    )  # fmt: skip


def _flags(closed: p.Shift, receipt: p.CashMovement, cross: int) -> list[SyncFlag]:
    ctx = replace(KNOWS, closed_shifts={OLD.id: closed}, cross_received={(OLD.id, WAITER): cross})
    return merge_cash_movement(None, receipt, ctx).result.flags


def _row(report: p.ShiftReport) -> p.HandIn:
    [mine] = [h for h in report.hand_ins if h.staff_id == WAITER]
    return mine


def test_the_corte_says_what_another_drawer_received() -> None:
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)])
    row = _row(_report(OLD, [held], [got]))
    assert (row.received, row.received_elsewhere, row.pending) == (0, 13000, 0)
    lowered = _fix(2, got, -3000)
    row = _row(_report(OLD, [held], [got, lowered]))
    assert (row.received_elsewhere, row.pending) == (10000, 3000)
    assert received_elsewhere_of(OLD.id, [got, lowered]) == {WAITER: 10000}


def test_a_held_receipt_or_correction_received_nothing_elsewhere() -> None:
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)])
    flagged = got.model_copy(update={"flags": HELD})
    assert _row(_report(OLD, [held], [flagged])).received_elsewhere == 0
    lowered = _fix(2, got, -3000).model_copy(update={"flags": HELD})
    assert _row(_report(OLD, [held], [got, lowered])).received_elsewhere == 13000
    assert cross_received_of([flagged]) == {}
    assert cross_received_of([got, lowered]) == {(OLD.id, WAITER): 13000}


def test_what_a_close_left_loses_what_it_did_not_know_was_received() -> None:
    late = {WAITER: 13000}
    assert left_by_close(_closed(13000, 0).close, late) == {WAITER: 0}
    assert left_by_close(_closed(13000, 0).close, {WAITER: 5000}) == {WAITER: 8000}
    # it knew of 13000.00 and left 50.00 of another payment: all of it still left
    assert left_by_close(_closed(5000, 13000).close, late) == {WAITER: 5000}
    # a close from before v0.99.0 loses nothing
    assert left_by_close(_closed(13000, None).close, late) == {WAITER: 13000}


def test_receiving_a_late_closes_cash_again_is_flagged() -> None:
    assert SyncFlag.duplicate_hand_in in _flags(_closed(13000, 0), _left_receipt(1, 13000), 13000)
    # what another drawer did not receive is still hers to hand over, unflagged
    assert SyncFlag.duplicate_hand_in not in (
        _flags(_closed(13000, 0), _left_receipt(1, 8000), 5000)
    )


def test_a_close_that_knew_of_the_receipt_leaves_the_rest() -> None:
    closed = _closed(5000, 13000)
    assert SyncFlag.duplicate_hand_in not in _flags(closed, _left_receipt(1, 5000), 13000)
    assert SyncFlag.duplicate_hand_in in _flags(closed, _left_receipt(1, 5001), 13000)


def test_a_close_from_before_v0_99_is_judged_as_before() -> None:
    closed = _closed(13000, None)
    assert SyncFlag.duplicate_hand_in not in _flags(closed, _left_receipt(1, 13000), 13000)


def test_the_other_drawers_receipt_in_the_same_push_counts_too() -> None:
    cross = _receipt(1, 13000, [uid(9, 1)], t=50).model_copy(update={"created_by": MANAGER})
    again = _left_receipt(2, 13000)
    merged = merge_push(
        push(cross, again, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (_closed(13000, 0), NEW)}),
        KNOWS,
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.duplicate_hand_in not in flags[cross.id]
    assert SyncFlag.duplicate_hand_in in flags[again.id]


def test_a_late_closes_cash_another_drawer_received_is_owed_no_more() -> None:
    got = _receipt(1, 13000, [uid(9, 1)])
    assert left_owed(_closed(13000, 0), [])
    assert not left_owed(_closed(13000, 0), [got])
    assert left_owed(_closed(13000, None), [got])
    assert left_owed(_closed(13000, 0), [got.model_copy(update={"flags": HELD})])
