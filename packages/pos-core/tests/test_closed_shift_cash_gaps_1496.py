"""#1496 (follow-up of #1487, proposed, recommended default "marcar-y-corregir"): the two gaps the
cash a closed shift left with a waiter had.

1. Two tablets that both receive it before either syncs. Both receipts happened, so both are
   stored and both stay in their drawer's expected cash (a fact is never rewritten). The one that
   reaches the server when another receipt of the same closed shift and waiter is already there
   (or earlier in the same push) is flagged `duplicate_hand_in`: a manager sees it, and the
   tablets show it on each drawer's receipt until a correction takes it out of the drawer that
   does not have the cash. The closed corte counts at most what she owed (#1487).
2. A closed shift older than `LEFT_SHIFTS_DAYS` whose cash is not all received yet stays in the
   snapshot (`left_shifts`), so a phone that downloads one keeps showing what is still pending.

Shift `CLOSED` (id 8-1) left Ana (WAITER) 130.00; `OPEN` (8-2) and `OTHER` (8-3) are two open
shifts on two registers of the location.
"""

import datetime as dt
from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, CTX, DEVICE0, ITEMS, MANAGER, STAFF, WAITER, at, shift, uid
from pos_documents import shift_close as close_of
from test_flags_shifts_and_push import push

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import LEFT_SHIFTS_DAYS, PushOutcome
from tamal_pos_core import StoredDocuments, merge_cash_movement, merge_push
from tamal_pos_core.shifts import expected_cash_of, left_shifts

LEFT = p.HandInLeft(staff_id=WAITER, amount=13000)
CLOSED = shift(1, close=close_of(20, by=MANAGER).model_copy(update={"hand_ins_left": [LEFT]}), t=20)
OPEN = shift(2, t=30)
OTHER = shift(3, t=30, device_id=UUID(int=21))
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def _receipt(
    n: int, *, into: p.Shift = OPEN, waiter: UUID = WAITER, closed: UUID = CLOSED.id, t: float = 40
) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=into.id,
        kind=p.CashMovementKind.cash_in,
        amount=13000,
        reason_code="waiter_hand_in",
        from_staff_id=waiter,
        from_shift_id=closed,
        created_at=at(t),
        created_by=CASHIER,
        authorized_by=MANAGER,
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


# Item 1: a second receipt of the same cash is stored, counted and flagged ------------------------


def test_a_receipt_of_cash_another_receipt_already_received_is_stored_and_flagged() -> None:
    held = replace(
        KNOWS, left_received={(CLOSED.id, WAITER): 13000}, closed_shifts={CLOSED.id: CLOSED}
    )
    second = merge_cash_movement(None, _receipt(2, into=OTHER), held)
    assert second.result.outcome is PushOutcome.applied
    assert SyncFlag.duplicate_hand_in in second.result.flags
    assert second.document is not None
    assert SyncFlag.duplicate_hand_in in second.document.flags
    # the first of its kind receives what the close left: no flag
    first = replace(KNOWS, closed_shifts={CLOSED.id: CLOSED})
    assert (
        SyncFlag.duplicate_hand_in not in merge_cash_movement(None, _receipt(1), first).result.flags
    )
    # security review: more than the close left, a waiter it left nothing with, or a closed shift
    # the server does not hold here, is flagged even with no receipt before it
    for odd in [
        _receipt(3).model_copy(update={"amount": 13001}),
        _receipt(4, waiter=MANAGER),
        _receipt(5, closed=uid(8, 9)),
    ]:
        assert SyncFlag.duplicate_hand_in in merge_cash_movement(None, odd, first).result.flags


def test_a_receipt_of_a_shift_closed_in_the_same_push_is_not_flagged() -> None:
    """Security round 2: an offline tablet closes its shift, opens the next and receives the
    cash the close left, then syncs it all at once."""
    receipt = _receipt(1)
    merged = merge_push(
        push(CLOSED, OPEN, receipt, device_id=DEVICE0),
        StoredDocuments(shifts={}),
        KNOWS,
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.duplicate_hand_in not in flags[receipt.id]
    over = _receipt(2, t=41).model_copy(update={"amount": 1})
    again = merge_push(
        push(CLOSED, OPEN, receipt, over, device_id=DEVICE0), StoredDocuments(shifts={}), KNOWS
    )
    assert SyncFlag.duplicate_hand_in in {r.id: r.flags for r in again.results}[over.id]


def test_receive_correct_and_receive_the_rest_in_one_push_flags_nothing() -> None:
    """Skeptic round 1: a correction in the same push lowers what its receipt received."""
    first = _receipt(1)
    # #1527: the correction of such a receipt is a manager's too, or it lowers nothing
    fixed = _fix(2, first, -3000).model_copy(update={"authorized_by": MANAGER})
    rest = _receipt(3, t=41).model_copy(update={"amount": 3000})
    merged = merge_push(
        push(first, fixed, rest, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (CLOSED, OPEN)}),
        KNOWS,
    )
    assert all(SyncFlag.duplicate_hand_in not in r.flags for r in merged.results)


def test_at_most_so_many_older_closed_shifts_still_owed_are_sent() -> None:
    """Security review: a bound on what closes could make every snapshot carry; the latest closed
    first."""
    from tamal_contracts.sync import LEFT_SHIFTS_OWED_MAX  # new in #1496: imported here

    assert CLOSED.close is not None
    base = CLOSED.close.at - dt.timedelta(days=LEFT_SHIFTS_DAYS + 1)
    many = [
        shift(
            100 + i,
            close=close_of(0, by=MANAGER).model_copy(
                update={"hand_ins_left": [LEFT], "at": base - dt.timedelta(minutes=i)}
            ),
        )
        for i in range(LEFT_SHIFTS_OWED_MAX + 2)
    ]
    sent = left_shifts(many, [], now=CLOSED.close.at)
    assert len(sent) == LEFT_SHIFTS_OWED_MAX
    assert {s.id for s in sent} == {s.id for s in many[:LEFT_SHIFTS_OWED_MAX]}


def test_receiving_what_is_still_owed_after_a_correction_is_no_second_receipt() -> None:
    """The first receipt was corrected down to 100.00 of her 130.00: receiving the other 30.00 is
    right; anything above it takes more than the close left with her."""
    part = replace(
        KNOWS, left_received={(CLOSED.id, WAITER): 10000}, closed_shifts={CLOSED.id: CLOSED}
    )
    rest = _receipt(2).model_copy(update={"amount": 3000})
    assert SyncFlag.duplicate_hand_in not in merge_cash_movement(None, rest, part).result.flags
    more = rest.model_copy(update={"amount": 3001})
    assert SyncFlag.duplicate_hand_in in merge_cash_movement(None, more, part).result.flags
    # a closed shift the server does not hold left nothing it knows of: any second one is flagged
    blind = replace(part, closed_shifts={})
    assert SyncFlag.duplicate_hand_in in merge_cash_movement(None, rest, blind).result.flags


def test_two_receipts_of_the_same_cash_in_one_push_flag_the_second() -> None:
    first, second = _receipt(1), _receipt(2, into=OTHER, t=41)
    merged = merge_push(
        push(first, second, device_id=DEVICE0),
        StoredDocuments(shifts={s.id: s for s in (CLOSED, OPEN, OTHER)}),
        KNOWS,
    )
    flags = {r.id: r.flags for r in merged.results}
    assert SyncFlag.duplicate_hand_in not in flags[first.id]
    assert SyncFlag.duplicate_hand_in in flags[second.id]
    assert {m.id for m in merged.cash_movements} == {first.id, second.id}


def test_a_receipt_sent_again_keeps_the_flags_it_got_when_it_arrived() -> None:
    stored = _receipt(1)
    held = replace(KNOWS, left_received={(CLOSED.id, WAITER): 13000})
    again = merge_cash_movement(stored, stored, held)
    assert again.result.outcome is PushOutcome.unchanged
    assert again.result.flags == []


def test_both_drawers_count_their_receipt_until_one_is_corrected() -> None:
    """Never refused, never rewritten: each drawer expects the 130.00 it says it received, so the
    one that does not have it shows short until its cashier corrects the receipt."""
    a, b = _receipt(1), _receipt(2, into=OTHER)
    moves = [a, b]
    shifts = [CLOSED, OPEN, OTHER]
    assert expected_cash_of(OPEN, [], moves, shifts=shifts) == 163000
    assert expected_cash_of(OTHER, [], moves, shifts=shifts) == 163000
    fixed = [*moves, _fix(3, b, -13000)]
    assert expected_cash_of(OTHER, [], fixed, shifts=shifts) == 150000


def test_the_pairs_a_stored_receipt_names() -> None:
    from tamal_pos_core.table_cash import left_received_of  # new in #1496: imported here

    plain = _receipt(5).model_copy(update={"from_shift_id": None})
    gone = _receipt(6, waiter=CASHIER)
    moves = [_receipt(1), _receipt(2, waiter=MANAGER), plain, _fix(3, _receipt(1), -100)]
    moves += [gone, _fix(4, gone, -20000)]  # corrected below 0: nothing received
    assert left_received_of(moves) == {
        (CLOSED.id, WAITER): 12900,
        (CLOSED.id, MANAGER): 13000,
        (CLOSED.id, CASHIER): 0,
    }


# Item 2: a closed shift whose cash is still owed stays in the snapshot, whatever its age -------


def test_a_closed_shift_older_than_the_reach_stays_while_her_cash_is_owed() -> None:
    assert CLOSED.close is not None
    later = CLOSED.close.at + dt.timedelta(days=LEFT_SHIFTS_DAYS, seconds=1)
    held = [CLOSED, OPEN, shift(4, close=close_of(20), t=20)]
    assert left_shifts(held, [], now=later) == [CLOSED]
    # part of it received (a correction lowered the receipt): still owed
    part = _receipt(1)
    assert left_shifts(held, [part, _fix(2, part, -3000)], now=later) == [CLOSED]
    # all of it received: it goes once it is past the reach, and stays within it
    assert left_shifts(held, [part], now=later) == []
    assert left_shifts(held, [part], now=CLOSED.close.at) == [CLOSED]
