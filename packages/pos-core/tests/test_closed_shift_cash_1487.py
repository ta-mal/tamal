"""#1487 items 1 and 2 (proposed, recommended default "siguiente-turno"): the cash a closed shift
left with a waiter (`ShiftClose.hand_ins_left`) is received in a later open shift.

- The receipt is a `cash_in` in the open shift (`shift_id`) that names her (`from_staff_id`) and
  the closed shift (`from_shift_id`): its cash is in the open drawer's expected cash, it is no
  hand-in of the open shift, and the closed shift's report counts it as received after the close.
- It is a manager's: its maker or its `authorized_by` holds `pos.reopen`, else it is stored and
  flagged `permission_missing`; a manager's proof signs the waiter and the closed shift.
- A snapshot sends the closed shifts that left cash (`left_shifts`) within `LEFT_SHIFTS_DAYS`.

Shift `CLOSED` (id 8-1) is Ana's earlier corte, closed by a manager leaving her 130.00; shift
`OPEN` (id 8-2) the next cashier's, float 1,500.00. Every number is worked out in the comments.
"""

import datetime as dt
from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    pin_session,
    shift,
    shift_close,
    uid,
)
from pydantic import ValidationError
from test_flags_shifts_and_push import push

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import LEFT_SHIFTS_DAYS
from tamal_pos_core import StoredDocuments, merge_cash_movement, merge_push
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of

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


def _late_receipt(
    n: int,
    amount: int,
    *,
    by: UUID = CASHIER,
    authorized_by: UUID | None = MANAGER,
    proof: str | None = None,
    t: float = 40,
) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=OPEN.id,
        kind=p.CashMovementKind.cash_in,
        amount=amount,
        reason_code="waiter_hand_in",
        from_staff_id=WAITER,
        from_shift_id=CLOSED.id,
        created_at=at(t),
        created_by=by,
        authorized_by=authorized_by,
        authorization_proof=proof,
        device_id=DEVICE0,
    )


def _fix(n: int, of: p.CashMovement, amount: int) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=of.shift_id,
        kind=p.CashMovementKind.correction,
        amount=amount,
        reason_code="counted_wrong",
        corrects_id=of.id,
        created_at=at(50),
        created_by=CASHIER,
        device_id=DEVICE0,
    )


def _hand_in(report: p.ShiftReport) -> p.HandIn:
    [mine] = [h for h in report.hand_ins if h.staff_id == WAITER]
    return mine


def _report(of: p.Shift, orders: list[p.Order], moves: list[p.CashMovement]) -> p.ShiftReport:
    shifts = [CLOSED, OPEN]
    report = shift_report(of, orders, moves, location_name="Centro", names={}, shifts=shifts)
    if of.close is None:
        assert report.expected_cash == expected_cash_of(of, orders, moves, shifts=shifts)
    return report


# Item 1: received in the next open shift ---------------------------------------------------------


def test_cash_a_closed_shift_left_lands_in_the_open_drawer_and_is_received_in_the_old_one() -> None:
    # Ana took 130.00 at her table in the closed shift and never handed it over
    held = _paid(1, 13000, CLOSED, 10)
    before = _report(CLOSED, [held], [])
    assert (_hand_in(before).pending, before.expected_cash) == (13000, 150000)
    got = _late_receipt(1, 13000)
    # the open drawer: 1,500.00 float + 130.00 received; it is no hand-in of the open shift
    now = _report(OPEN, [held], [got])
    assert now.expected_cash == 163000
    assert now.hand_ins == []
    assert got in now.cash_movements
    # the closed shift: she owes nothing now, 130.00 received after the close; its drawer's
    # expected cash is what it was (the cash went into the open drawer)
    after = _report(CLOSED, [held], [got])
    mine = _hand_in(after)
    assert (mine.pending, mine.received_after_close, mine.received) == (0, 13000, 0)
    assert after.expected_cash == before.expected_cash
    assert after.cash_movements == []


def test_a_late_receipt_is_not_a_receipt_of_her_cash_in_the_open_shift() -> None:
    # she also took 50.00 at a table in the open shift: the late 130.00 does not receive it
    old, new = _paid(1, 13000, CLOSED, 10), _paid(2, 5000, OPEN, 35)
    now = _report(OPEN, [old, new], [_late_receipt(1, 13000)])
    assert (_hand_in(now).pending, now.expected_cash) == (5000, 163000)


def test_what_a_late_receipt_received_counts_its_corrections_and_at_most_what_she_owed() -> None:
    held = _paid(1, 13000, CLOSED, 10)
    got = _late_receipt(1, 13000)
    # corrected by -30.00: 100.00 received after the close, she still owes 30.00
    fixed = _hand_in(_report(CLOSED, [held], [got, _fix(2, got, -3000)]))
    assert (fixed.pending, fixed.received_after_close) == (3000, 10000)
    # received 200.00 for her 130.00: the closed shift counts 130.00; the open drawer has 200.00
    more = _late_receipt(3, 20000)
    over = _hand_in(_report(CLOSED, [held], [more]))
    assert (over.pending, over.received_after_close) == (0, 13000)
    assert _report(OPEN, [held], [more]).expected_cash == 170000


def test_a_late_receipt_naming_another_waiter_receives_nothing_of_hers() -> None:
    held = _paid(1, 13000, CLOSED, 10)
    other = _late_receipt(1, 13000).model_copy(update={"from_staff_id": CASHIER})
    assert _hand_in(_report(CLOSED, [held], [other])).pending == 13000


# The manager, checked by the server --------------------------------------------------------------


def test_a_late_receipt_needs_a_person_who_may_reopen() -> None:
    # the cashier alone holds `pos.cash_movement` but not `pos.reopen`
    alone = _late_receipt(1, 13000, authorized_by=None)
    assert SyncFlag.permission_missing in merge_cash_movement(None, alone, KNOWS).result.flags
    allowed = merge_cash_movement(None, _late_receipt(2, 13000), KNOWS).result.flags
    assert SyncFlag.permission_missing not in allowed
    # a manager at the register needs nobody else
    own = _late_receipt(3, 13000, by=MANAGER, authorized_by=None)
    assert SyncFlag.permission_missing not in merge_cash_movement(None, own, KNOWS).result.flags


def _signed(receipt: p.CashMovement, *, waiter: UUID, closed: UUID | None) -> str:
    message = pin.cash_movement_authorization_message(
        MANAGER,
        DEVICE0,
        receipt.id,
        receipt.created_at,
        "cash_in",
        receipt.amount,
        shift_id=receipt.shift_id,
        created_by=receipt.created_by,
        reason_code=receipt.reason_code,
        from_staff_id=waiter,
        from_shift_id=closed,
    )
    return pin.prove(PROOF_KEYS[MANAGER], message)


@pytest.mark.parametrize(
    ("waiter", "closed", "proven"),
    [
        (WAITER, CLOSED.id, True),
        # a proof that signs nothing of the closed shift (an old message), or another shift or
        # another waiter, is not this receipt's: it is stored, held, never refused
        (WAITER, None, False),
        (WAITER, uid(8, 3), False),
        (MANAGER, CLOSED.id, False),
    ],
)
def test_the_managers_proof_signs_the_waiter_and_the_closed_shift(
    waiter: UUID, closed: UUID | None, proven: bool
) -> None:
    receipt = _late_receipt(1, 13000)
    receipt = receipt.model_copy(
        update={"authorization_proof": _signed(receipt, waiter=waiter, closed=closed)}
    )
    checked = replace(KNOWS, device_id=DEVICE0, proof_keys=PROOF_KEYS)
    merged = merge_push(
        push(receipt, device_id=DEVICE0, pin_sessions=[pin_session(1, CASHIER, t=30)]),
        StoredDocuments(shifts={OPEN.id: OPEN}),
        checked,
    )
    flags = merged.results[-1].flags
    assert (SyncFlag.identity_unverified not in flags) is proven


def test_the_message_of_any_other_movement_is_what_it_was() -> None:
    base = pin.cash_movement_authorization_message(
        MANAGER, DEVICE0, uid(7, 1), at(40), "cash_in", 13000,
        shift_id=OPEN.id, created_by=CASHIER, reason_code="waiter_hand_in",
    )  # fmt: skip
    same = pin.cash_movement_authorization_message(
        MANAGER, DEVICE0, uid(7, 1), at(40), "cash_in", 13000,
        shift_id=OPEN.id, created_by=CASHIER, reason_code="waiter_hand_in", from_staff_id=WAITER,
    )  # fmt: skip
    assert base == same and base.count(b"\n") == 13
    late = pin.cash_movement_authorization_message(
        MANAGER, DEVICE0, uid(7, 1), at(40), "cash_in", 13000,
        shift_id=OPEN.id, created_by=CASHIER, reason_code="waiter_hand_in",
        from_staff_id=WAITER, from_shift_id=CLOSED.id,
    )  # fmt: skip
    assert late == base + f"\n{WAITER}\n{CLOSED.id}".encode("ascii")


@pytest.mark.parametrize(
    "update",
    [
        {"from_staff_id": None},
        # #1511: with `covers_payment_ids` it is an open shift's receipt (its own test file)
        {"from_shift_id": OPEN.id},
        {"kind": p.CashMovementKind.cash_out, "from_staff_id": None},
    ],
)
def test_a_late_receipt_has_one_shape(update: dict[str, object]) -> None:
    data = _late_receipt(1, 13000).model_dump() | update
    with pytest.raises(ValidationError):
        p.CashMovement.model_validate(data)


# Item 2: the snapshot keeps the closed shifts that left cash ------------------------------------


def test_a_snapshot_sends_the_closed_shifts_that_left_cash_for_as_long_as_a_device_keeps_them() -> (
    None
):
    from tamal_pos_core.shifts import left_shifts  # new in #1487: imported here, so the others run

    assert CLOSED.close is not None
    closed_at = CLOSED.close.at
    plain = shift(3, close=shift_close(20), t=20)  # left nothing
    held = [CLOSED, OPEN, plain]
    # #1496: all of it received, so the reach alone keeps it (one still owed stays, see there)
    got = [_late_receipt(1, 13000)]
    assert left_shifts(held, got, now=closed_at + dt.timedelta(days=LEFT_SHIFTS_DAYS)) == [CLOSED]
    later = closed_at + dt.timedelta(days=LEFT_SHIFTS_DAYS, seconds=1)
    assert left_shifts(held, got, now=later) == []


def test_a_snapshot_sends_the_receipts_of_a_closed_shifts_cash_with_their_corrections() -> None:
    """The receipt's correction is in the receiving shift and names no closed shift: without it a
    device that downloads a snapshot after that shift closed reads the whole amount received."""
    from tamal_pos_core.shifts import left_receipts  # new in #1487: imported here

    receipt = _late_receipt(1, 13700)
    fixed = _fix(2, receipt, -3700)
    other = _fix(3, receipt.model_copy(update={"id": uid(7, 9)}), 5000)  # of a receipt not sent
    assert left_receipts([receipt, fixed, other], [CLOSED]) == [receipt, fixed]
    assert left_receipts([receipt, fixed], []) == []
