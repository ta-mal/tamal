"""#1502 (follow-up of #1496, proposed, recommended default "dar-por-perdido"): a manager writes off
the cash a closed shift left with a waiter (`ShiftClose.hand_ins_left`) that nobody will hand over.

- The write-off is its own fact: a cash movement of kind `write_off` in the device's open shift
  (`shift_id`) that names her (`from_staff_id`) and the closed shift (`from_shift_id`), with who,
  when, the amount in centavos and the reason (`reason_code`). It moves no drawer.
- It is a manager's: its maker or its `authorized_by` holds `pos.reopen`, else it is stored and
  flagged `permission_missing`, never refused.
- The closed shift's report shows it as written off (`HandIn.written_off`), not as owed; a closed
  shift whose cash is all received or written off is owed no more, so it leaves the snapshot.
- Cash accounted for twice (a write-off after a receipt of the same cash, or the reverse) is
  stored and flagged `duplicate_hand_in`.

Shift `CLOSED` (id 8-1) left Ana (WAITER) 130.00; `OPEN` (8-2) is the next cashier's, float
1,500.00.
"""

import datetime as dt
import re
from dataclasses import replace
from pathlib import Path
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    shift,
    shift_close,
    uid,
)
from pydantic import ValidationError
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import LEFT_SHIFTS_DAYS, PushOutcome
from tamal_pos_core import StoredDocuments, merge_cash_movement, merge_push
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of, left_owed, left_receipts, left_shifts
from tamal_pos_core.table_cash import WRITE_OFF_HELD_BY, left_received_of

REPO = Path(__file__).resolve().parents[3]

LEFT = p.HandInLeft(staff_id=WAITER, amount=13000)
CLOSED = shift(
    1,
    close=shift_close(20, 150000, by=MANAGER).model_copy(update={"hand_ins_left": [LEFT]}),
    t=20,
)
OPEN = shift(2, t=30)
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def _paid(i: int, amount: int, into: p.Shift, t: float) -> p.Order:
    pay = payment(i, amount, method="cash", t=t, device=1, shift_id=into.id)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": True})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=t + 1, device=1)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _move(
    n: int,
    amount: int,
    *,
    kind: p.CashMovementKind = p.CashMovementKind.write_off,
    by: UUID = CASHIER,
    authorized_by: UUID | None = MANAGER,
    t: float = 40,
) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=OPEN.id,
        kind=kind,
        amount=amount,
        reason_code="write_off_left" if kind is p.CashMovementKind.write_off else "waiter_hand_in",
        from_staff_id=WAITER,
        from_shift_id=CLOSED.id,
        created_at=at(t),
        created_by=by,
        authorized_by=authorized_by,
        device_id=DEVICE0,
    )


def _hand_in(report: p.ShiftReport) -> p.HandIn:
    [mine] = [h for h in report.hand_ins if h.staff_id == WAITER]
    return mine


def _report(of: p.Shift, orders: list[p.Order], moves: list[p.CashMovement]) -> p.ShiftReport:
    shifts = [CLOSED, OPEN]
    return shift_report(of, orders, moves, location_name="Centro", names={}, shifts=shifts)


# The fact and its shape ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "update",
    [
        {"from_staff_id": None},
        {"from_shift_id": None},
        {"from_shift_id": OPEN.id},
        {"covers_payment_ids": []},
        {"amount": 0},
        {"corrects_id": uid(7, 9)},
    ],
)
def test_a_write_off_names_the_waiter_and_another_closed_shift(update: dict[str, object]) -> None:
    data = _move(1, 13000).model_dump() | update
    with pytest.raises(ValidationError):
        p.CashMovement.model_validate(data)


def test_a_write_off_moves_no_drawer() -> None:
    held = _paid(1, 13000, CLOSED, 10)
    off = _move(1, 13000)
    # the open drawer: its float, nothing else; the write-off is no hand-in of the open shift
    now = _report(OPEN, [held], [off])
    assert now.expected_cash == expected_cash_of(OPEN, [held], [off], shifts=[CLOSED, OPEN])
    assert now.expected_cash == 150000
    assert now.hand_ins == []
    # the closed drawer: what it was
    assert _report(CLOSED, [held], [off]).expected_cash == _report(CLOSED, [held], []).expected_cash


# The corte shows it as written off, not as owed ---------------------------------------------------


def test_the_closed_corte_shows_it_written_off_not_owed() -> None:
    held = _paid(1, 13000, CLOSED, 10)
    mine = _hand_in(_report(CLOSED, [held], [_move(1, 13000)]))
    assert (mine.pending, mine.received_after_close, mine.written_off) == (0, 0, 13000)


def test_a_receipt_counts_first_and_the_write_off_at_most_what_is_left() -> None:
    held = _paid(1, 13000, CLOSED, 10)
    # 30.00 received in a later shift, then the manager writes off the 100.00 still owed
    part = [_move(1, 3000, kind=p.CashMovementKind.cash_in), _move(2, 10000, t=41)]
    mine = _hand_in(_report(CLOSED, [held], part))
    assert (mine.pending, mine.received_after_close, mine.written_off) == (0, 3000, 10000)
    # received in full after a write-off of it all: the cash is real, so the receipt counts and
    # the write-off counts for what is left of it, nothing
    both = [_move(3, 13000), _move(4, 13000, kind=p.CashMovementKind.cash_in, t=41)]
    again = _hand_in(_report(CLOSED, [held], both))
    assert (again.pending, again.received_after_close, again.written_off) == (0, 13000, 0)
    # a write-off of part of it: the rest is still owed
    some = _hand_in(_report(CLOSED, [held], [_move(5, 4000)]))
    assert (some.pending, some.written_off) == (9000, 4000)


# The manager, checked by the server ---------------------------------------------------------------


def test_a_write_off_needs_a_person_who_may_reopen_and_is_stored_either_way() -> None:
    alone = merge_cash_movement(None, _move(1, 13000, authorized_by=None), KNOWS)
    assert alone.result.outcome is PushOutcome.applied
    assert SyncFlag.permission_missing in alone.result.flags
    assert alone.document is not None and alone.document.kind is p.CashMovementKind.write_off
    allowed = merge_cash_movement(None, _move(2, 13000), KNOWS).result.flags
    assert SyncFlag.permission_missing not in allowed
    own = _move(3, 13000, by=MANAGER, authorized_by=None)
    assert SyncFlag.permission_missing not in merge_cash_movement(None, own, KNOWS).result.flags


@pytest.mark.parametrize(
    "held", [SyncFlag.permission_missing, SyncFlag.identity_unverified, SyncFlag.unknown_staff]
)
def test_a_held_write_off_writes_off_nothing(held: SyncFlag) -> None:
    """Security review: a write-off the server flagged as not a manager's is stored, but the
    cash stays owed, on the corte and in the snapshot, until a manager's write-off stands."""
    paid = _paid(1, 13000, CLOSED, 10)
    off = _move(1, 13000).model_copy(update={"flags": [held]})
    mine = _hand_in(_report(CLOSED, [paid], [off]))
    assert (mine.pending, mine.written_off) == (13000, 0)
    assert left_owed(CLOSED, [off])
    assert left_received_of([off]) == {}


def test_the_held_flags_are_the_same_in_the_migration_and_the_tablet() -> None:
    """The push's SQL and the tablet copy `WRITE_OFF_HELD_BY`; the snapshot's SQL reads it."""
    want = sorted(flag.value for flag in WRITE_OFF_HELD_BY)
    sql = (REPO / "supabase/migrations/20261225180100_pos_write_off.sql").read_text()
    found = re.search(r"m\.flags && array\[([^\]]*)\]", sql)
    assert found is not None
    assert sorted(re.findall(r"'(\w+)'", found.group(1))) == want
    ts = (REPO / "apps/app/src/local/handIn.ts").read_text()
    listed = re.search(r"WRITE_OFF_HELD_BY: readonly string\[\] = \[([^\]]*)\]", ts)
    assert listed is not None
    assert sorted(re.findall(r"'(\w+)'", listed.group(1))) == want


def test_a_correction_of_a_write_off_counts_for_nothing_owed() -> None:
    """Security review: the app never corrects a write-off; one sent anyway neither writes off
    more nor makes the cash owed again."""
    paid = _paid(1, 13000, CLOSED, 10)
    off = _move(1, 13000)
    fix = p.CashMovement(
        id=uid(7, 2), shift_id=OPEN.id, kind=p.CashMovementKind.correction, amount=-13000,
        reason_code="counted_wrong", corrects_id=off.id, created_at=at(50), created_by=CASHIER,
        device_id=DEVICE0,
    )  # fmt: skip
    mine = _hand_in(_report(CLOSED, [paid], [off, fix]))
    assert (mine.pending, mine.written_off) == (0, 13000)
    assert not left_owed(CLOSED, [off, fix])
    assert left_received_of([off, fix]) == {(CLOSED.id, WAITER): 13000}


def test_a_write_off_held_in_the_push_does_not_count_for_a_later_receipt() -> None:
    off = _move(1, 13000, authorized_by=None)  # a cashier alone: permission_missing
    got = _move(2, 13000, kind=p.CashMovementKind.cash_in, t=41)
    merged = merge_push(
        push(CLOSED, OPEN, off, got, device_id=DEVICE0), StoredDocuments(shifts={}), KNOWS
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.permission_missing in flags[off.id]
    assert SyncFlag.duplicate_hand_in not in flags[got.id]


def test_a_write_off_is_set_once() -> None:
    first = _move(1, 13000)
    stored = merge_cash_movement(None, first, KNOWS).document
    assert stored is not None
    later = merge_cash_movement(stored, first.model_copy(update={"amount": 1}), KNOWS)
    assert later.document is not None and later.document.amount == 13000


def test_cash_written_off_and_received_is_flagged_whichever_comes_second() -> None:
    held = replace(KNOWS, closed_shifts={CLOSED.id: CLOSED})
    received = replace(held, left_received={(CLOSED.id, WAITER): 13000})
    late_off = merge_cash_movement(None, _move(1, 13000), received)
    assert SyncFlag.duplicate_hand_in in late_off.result.flags
    assert (
        SyncFlag.duplicate_hand_in
        not in merge_cash_movement(None, _move(2, 13000), held).result.flags
    )
    # the write-off counts as accounted for: a receipt after it is flagged, in one push too
    off, got = _move(3, 13000), _move(4, 13000, kind=p.CashMovementKind.cash_in, t=41)
    merged = merge_push(
        push(CLOSED, OPEN, off, got, device_id=DEVICE0), StoredDocuments(shifts={}), KNOWS
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.duplicate_hand_in not in flags[off.id]
    assert SyncFlag.duplicate_hand_in in flags[got.id]


def test_what_the_push_reads_as_accounted_for_counts_write_offs() -> None:
    moves = [_move(1, 3000, kind=p.CashMovementKind.cash_in), _move(2, 10000)]
    assert left_received_of(moves) == {(CLOSED.id, WAITER): 13000}


# The snapshot and the device let it go ------------------------------------------------------------


def test_a_closed_shift_all_written_off_is_owed_no_more_and_leaves_the_snapshot() -> None:
    off = _move(1, 13000)
    assert left_owed(CLOSED, []) and not left_owed(CLOSED, [off])
    assert left_owed(CLOSED, [_move(2, 12999)])
    late = at(20) + dt.timedelta(days=LEFT_SHIFTS_DAYS + 1)
    assert left_shifts([CLOSED, OPEN], [], now=late) == [CLOSED]
    assert left_shifts([CLOSED, OPEN], [off], now=late) == []
    # within its days it is still sent, with the write-off, so a device stops showing it owed
    soon = at(20) + dt.timedelta(days=1)
    assert left_shifts([CLOSED, OPEN], [off], now=soon) == [CLOSED]
    assert left_receipts([off], [CLOSED]) == [off]
