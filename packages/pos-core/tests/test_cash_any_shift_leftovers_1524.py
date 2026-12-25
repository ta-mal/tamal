"""#1524 (review leftovers of #1511, "cualquier-turno", proposed): a receipt in one open shift of a
waiter's cash charged into another (`is_cross_receipt`).

- Its correction pushed once the server holds the named shift closed changes that closed corte, so
  it is a manager's (`pos.reopen`), as the receipt itself is then (security review); one held so
  changes nothing in the closed corte (it stays in its own drawer, as a held receipt does).
- A receipt held as not a cashier's (`CROSS_HELD_BY`) receives nothing in the shift it names, so
  it covers no payment there either: a manager's redo of it is no `duplicate_hand_in`.

Shifts and builders as in `test_cash_any_shift_1511`: `OLD` (8-1) is where Ana's tablet charged,
`NEW` (8-2) the drawer that received it.
"""

from dataclasses import replace

from pos_documents import DEVICE0, MANAGER, WAITER, shift, shift_close, uid
from test_cash_any_shift_1511 import (
    KNOWS,
    NEW,
    OLD,
    _fix,
    _paid,
    _pay_id,
    _pending,
    _receipt,
    _report,
)
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.table_cash import covered_payments_of

CLOSED = shift(1, t=60, close=shift_close(60, 150000))
"""`OLD` as the server holds it once its cashier closed it."""
HELD = [SyncFlag.permission_missing]


def _flags_of(
    fix: p.CashMovement, *, stored: list[p.CashMovement], **ctx: object
) -> list[SyncFlag]:
    shifts = {s.id: s for s in (CLOSED, NEW)}
    merged = merge_push(
        push(fix, device_id=DEVICE0),
        StoredDocuments(shifts=shifts, cash_movements={m.id: m for m in stored}),
        replace(KNOWS, **ctx),  # type: ignore[arg-type]
    )
    [result] = [r for r in merged.results if r.id == fix.id]
    return result.flags


def test_a_correction_after_the_named_shift_closed_is_a_managers() -> None:
    got = _receipt(1, 13000, [uid(9, 1)])
    for amount in (3000, -3000):
        assert SyncFlag.permission_missing in _flags_of(_fix(2, got, amount), stored=[got])
        managed = _fix(2, got, amount).model_copy(update={"authorized_by": MANAGER})
        assert SyncFlag.permission_missing not in _flags_of(managed, stored=[got])


def test_the_real_api_hands_over_the_receipt_it_corrects() -> None:
    """`push_apply` loads only the push's own ids, so the receipt comes in `corrected`."""
    got = _receipt(1, 13000, [uid(9, 1)])
    flags = _flags_of(_fix(2, got, -3000), stored=[], corrected={got.id: got})
    assert SyncFlag.permission_missing in flags


def test_a_correction_sent_before_its_receipt_is_still_a_managers() -> None:
    """Security review: a device that puts the correction first in the push, or pushes it
    before the receipt, gets no pass."""
    got = _receipt(1, 13000, [uid(9, 1)]).model_copy(update={"authorized_by": MANAGER})
    fix = _fix(2, got, -3000)
    merged = merge_push(
        push(fix, got, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (CLOSED, NEW)}),
        KNOWS,
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.permission_missing not in flags[got.id]
    assert SyncFlag.permission_missing in flags[fix.id]
    # the receipt not on the server at all: it cannot tell, so a manager's too
    assert SyncFlag.permission_missing in _flags_of(fix, stored=[])
    managed = fix.model_copy(update={"authorized_by": MANAGER})
    assert SyncFlag.permission_missing not in _flags_of(managed, stored=[])


def test_a_correction_while_the_named_shift_is_open_is_a_cashiers() -> None:
    got = _receipt(1, 13000, [uid(9, 1)])
    merged = merge_push(
        push(_fix(2, got, -3000), device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (OLD, NEW)}, cash_movements={got.id: got}),
        KNOWS,
    )
    assert all(SyncFlag.permission_missing not in r.flags for r in merged.results)
    # sent ahead of the receipt in the same push: the server cannot tell yet, a manager's
    fix = _fix(2, got, -3000)
    merged = merge_push(
        push(fix, got, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (OLD, NEW)}),
        KNOWS,
    )
    flags = {r.id: r.flags for r in merged.results}
    assert (flags[got.id], flags[fix.id]) == ([], [SyncFlag.permission_missing])
    # the receipt first, then its correction, in one push: a cashier's
    merged = merge_push(
        push(got, fix, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (OLD, NEW)}),
        KNOWS,
    )
    assert all(r.flags == [] for r in merged.results)
    # unless the server refuses that receipt (security review): it vouches for nothing
    merged = merge_push(
        push(got, fix, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (OLD, NEW)}),
        replace(KNOWS, refused_cash=frozenset({got.id})),
    )
    flags = {r.id: r.flags for r in merged.results}
    assert flags[fix.id] == [SyncFlag.permission_missing]


def test_a_correction_held_so_lowers_nothing_in_the_closed_corte() -> None:
    held = _paid(1, 13000, OLD, 25)
    got = _receipt(1, 13000, [_pay_id(held)])
    lowered = _fix(2, got, -3000).model_copy(update={"flags": HELD})
    assert _pending(_report(OLD, [held], [got, lowered])) == 0
    # the receiving drawer's own count still reads it (it is its movement), flagged for a manager
    assert _report(NEW, [held], [got, lowered]).expected_cash == 160000


def test_a_correction_held_so_makes_up_no_shortfall_in_the_closed_corte() -> None:
    first, second = _paid(1, 13000, OLD, 25), _paid(2, 5000, OLD, 26)
    got = _receipt(1, 13000, [_pay_id(first)])
    own = _receipt(3, 2000, [_pay_id(second)], t=45).model_dump() | {
        "shift_id": OLD.id,
        "from_shift_id": None,
    }
    short = p.CashMovement.model_validate(own)
    raised = _fix(2, got, 3000).model_copy(update={"flags": HELD})
    assert _pending(_report(OLD, [first, second], [got, short])) == 3000
    assert _pending(_report(OLD, [first, second], [got, short, raised])) == 3000


def test_a_held_cross_receipt_covers_no_payment() -> None:
    held = _receipt(1, 13000, [uid(9, 1)]).model_copy(update={"flags": HELD})
    assert covered_payments_of([held]) == {}
    # the shift's own receipt still covers what it names, flagged or not (it counts there)
    own = held.model_copy(update={"id": uid(7, 2), "shift_id": OLD.id, "from_shift_id": None})
    assert covered_payments_of([held, own]) == {uid(9, 1): own.id}


def test_a_managers_redo_of_a_held_cross_receipt_is_no_duplicate() -> None:
    # the waiter (no `pos.cash_movement`) "received" it; a manager then does it again
    first = _receipt(1, 13000, [uid(9, 1)]).model_copy(update={"created_by": WAITER})
    redo = _receipt(2, 13000, [uid(9, 1)], t=41).model_copy(update={"created_by": MANAGER})
    merged = merge_push(
        push(first, redo, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (OLD, NEW)}),
        KNOWS,
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.permission_missing in flags[first.id]
    assert SyncFlag.duplicate_hand_in not in flags[redo.id]
    # stored earlier instead: the server's covered payments leave it out
    later = merge_push(
        push(redo, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (OLD, NEW)}),
        replace(KNOWS, covered_payments=covered_payments_of([merged.cash_movements[0]])),
    )
    assert SyncFlag.duplicate_hand_in not in later.results[0].flags
