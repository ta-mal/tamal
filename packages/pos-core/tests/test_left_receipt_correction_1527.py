"""#1527 (security review of #1525): a correction of a receipt of the cash a closed shift's close
left with a waiter (#1487, `cash_in` with `from_shift_id` and no `covers_payment_ids`).

- The receipt is a manager's (`pos.reopen`), so its correction is too: it changes what the closed
  corte says was received after the close. Without the permission it is stored and flagged
  `permission_missing`, never refused.
- A correction so flagged (`WRITE_OFF_HELD_BY`) changes nothing in the closed corte
  (`received_after_close`, `pending`, `left_owed`); it stays in its own drawer's count.

Shifts and builders as in `test_closed_shift_cash_1487`: `CLOSED` (8-1) left Ana 130.00, `OPEN`
(8-2) is the drawer that received it.
"""

import datetime as dt
from dataclasses import replace

from pos_documents import DEVICE0, MANAGER, WAITER
from test_closed_shift_cash_1487 import (
    CLOSED,
    KNOWS,
    OPEN,
    _fix,
    _hand_in,
    _late_receipt,
    _paid,
    _report,
)
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import LEFT_SHIFTS_DAYS
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.shifts import left_owed, left_shifts
from tamal_pos_core.table_cash import left_received_of, received_after_close

HELD = [SyncFlag.permission_missing]


def _flags_of(
    fix: p.CashMovement, *, stored: list[p.CashMovement], **ctx: object
) -> list[SyncFlag]:
    merged = merge_push(
        push(fix, device_id=DEVICE0),
        StoredDocuments(
            shifts={s.id: s for s in (CLOSED, OPEN)}, cash_movements={m.id: m for m in stored}
        ),
        replace(KNOWS, **ctx),  # type: ignore[arg-type]
    )
    [result] = [r for r in merged.results if r.id == fix.id]
    return result.flags


def test_a_cashiers_correction_of_a_left_cash_receipt_is_held() -> None:
    got = _late_receipt(1, 13000)
    for amount in (3000, -3000):
        # the cashier alone holds `pos.cash_movement` but not `pos.reopen`
        assert SyncFlag.permission_missing in _flags_of(_fix(2, got, amount), stored=[got])
        managed = _fix(2, got, amount).model_copy(update={"authorized_by": MANAGER})
        assert SyncFlag.permission_missing not in _flags_of(managed, stored=[got])
        own = _fix(2, got, amount).model_copy(update={"created_by": MANAGER})
        assert SyncFlag.permission_missing not in _flags_of(own, stored=[got])


def test_the_real_api_hands_over_the_receipt_it_corrects() -> None:
    """`push_apply` loads only the push's own ids, so the receipt comes in `corrected`."""
    got = _late_receipt(1, 13000)
    flags = _flags_of(_fix(2, got, -3000), stored=[], corrected={got.id: got})
    assert SyncFlag.permission_missing in flags


def test_a_correction_of_an_ordinary_movement_is_still_a_cashiers() -> None:
    plain = _late_receipt(1, 13000).model_copy(
        update={"from_shift_id": None, "from_staff_id": None}
    )
    assert _flags_of(_fix(2, plain, -3000), stored=[plain]) == []


def test_a_held_correction_changes_nothing_in_the_closed_corte() -> None:
    held = _paid(1, 13000, CLOSED, 10)
    got = _late_receipt(1, 13000)
    for amount in (-3000, 5000):
        fix = _fix(2, got, amount).model_copy(update={"flags": HELD})
        mine = _hand_in(_report(CLOSED, [held], [got, fix]))
        assert (mine.pending, mine.received_after_close) == (0, 13000)
        assert received_after_close(CLOSED.id, [got, fix]) == {WAITER: 13000}
        # the receiving drawer's own count still reads it (it is its movement)
        assert _report(OPEN, [held], [got, fix]).expected_cash == 163000 + amount


def test_a_standing_correction_still_counts_in_the_closed_corte() -> None:
    held = _paid(1, 13000, CLOSED, 10)
    got = _late_receipt(1, 13000)
    fix = _fix(2, got, -3000).model_copy(update={"authorized_by": MANAGER})
    mine = _hand_in(_report(CLOSED, [held], [got, fix]))
    assert (mine.pending, mine.received_after_close) == (3000, 10000)


def test_a_held_receipt_receives_nothing_in_the_closed_corte() -> None:
    """Review round 1: a receipt held as not a manager's is read as a held correction is (and
    as a held write-off), so neither a new receipt nor a correction gets round the rule."""
    held = _paid(1, 13000, CLOSED, 10)
    got = _late_receipt(1, 13000, authorized_by=None).model_copy(update={"flags": HELD})
    mine = _hand_in(_report(CLOSED, [held], [got]))
    assert (mine.pending, mine.received_after_close) == (13000, 0)
    # its own drawer still counts it, for a manager to look at
    assert _report(OPEN, [held], [got]).expected_cash == 163000
    # a receipt and its correction both held (an offline push past its PIN sessions): nothing
    unproven = got.model_copy(update={"flags": [SyncFlag.identity_unverified]})
    fix = _fix(2, got, -3000).model_copy(update={"flags": [SyncFlag.identity_unverified]})
    assert received_after_close(CLOSED.id, [unproven, fix]) == {}
    # next to a standing receipt, only that one counts
    real = _late_receipt(3, 10000)
    assert received_after_close(CLOSED.id, [got, real]) == {WAITER: 10000}


def test_a_managers_redo_of_a_held_receipt_is_no_duplicate() -> None:
    shifts = {s.id: s for s in (CLOSED, OPEN)}
    first = _late_receipt(1, 13000, authorized_by=None)  # the cashier alone
    redo = _late_receipt(2, 13000, t=41)
    merged = merge_push(push(first, redo, device_id=DEVICE0), StoredDocuments(shifts=shifts), KNOWS)
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.permission_missing in flags[first.id]
    assert SyncFlag.duplicate_hand_in not in flags[redo.id]
    # stored earlier instead: what the server holds as received leaves it out
    [stored] = [m for m in merged.cash_movements if m.id == first.id]
    later = merge_push(
        push(redo, device_id=DEVICE0),
        StoredDocuments(shifts=shifts, cash_movements={stored.id: stored}),
        replace(KNOWS, left_received=left_received_of([stored])),
    )
    assert SyncFlag.duplicate_hand_in not in later.results[0].flags
    # a standing first receipt still makes the redo a second one
    proven = merge_push(
        push(_late_receipt(3, 13000), redo, device_id=DEVICE0),
        StoredDocuments(shifts=shifts),
        KNOWS,
    )
    assert SyncFlag.duplicate_hand_in in {r.id: r.flags for r in proven.results}[redo.id]


def test_a_held_lowering_correction_does_not_keep_the_shift_owed() -> None:
    """The snapshot keeps an older closed shift while its left cash is owed (`left_owed`)."""
    got = _late_receipt(1, 13000)
    fix = _fix(2, got, -13000).model_copy(update={"flags": HELD})
    assert not left_owed(CLOSED, [got, fix])
    assert left_owed(CLOSED, [got, fix.model_copy(update={"flags": []})])
    assert CLOSED.close is not None
    later = CLOSED.close.at + dt.timedelta(days=LEFT_SHIFTS_DAYS + 1)
    assert left_shifts([CLOSED], [got, fix], now=later) == []
