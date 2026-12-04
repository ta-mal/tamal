"""TM-162 review round 2: `permission_missing` for taking a payment (`pos.pay`), opening or
closing a shift (`pos.shift`) and a cash movement (`pos.cash_movement`), as for a void; and a
shift close whose `difference` is not its own counted_cash - expected_cash."""

from dataclasses import replace

from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    cash,
    line,
    order,
    payment,
    shift,
    shift_close,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_cash_movement, merge_order, merge_shift
from tamal_pos_core.merge import Merged

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def flags[T](merged: Merged[T]) -> list[SyncFlag]:
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def test_a_payment_needs_someone_who_may_take_payments() -> None:
    due = order([line(1)])
    paid = order([line(1)], payments=[payment(1, due.totals.total)])
    assert flags(merge_order(None, paid, KNOWS)) == []  # the cashier took it
    by_waiter = paid.payments[0].model_copy(update={"created_by": WAITER})
    waiter_paid = paid.model_copy(update={"payments": [by_waiter]})
    assert flags(merge_order(None, waiter_paid, KNOWS)) == [SyncFlag.permission_missing]


def test_a_shift_is_opened_and_closed_by_someone_who_may() -> None:
    assert flags(merge_shift(None, shift(), KNOWS)) == []
    assert flags(merge_shift(None, shift(opened_by=WAITER), KNOWS)) == [SyncFlag.permission_missing]
    stored = shift()
    closed_by_waiter = shift(t=10, close=shift_close(10, by=WAITER))
    assert flags(merge_shift(stored, closed_by_waiter, KNOWS)) == [SyncFlag.permission_missing]
    by_manager = shift(t=10, close=shift_close(10, by=MANAGER))
    assert flags(merge_shift(stored, by_manager, KNOWS)) == []


def test_a_cash_movement_needs_its_maker_or_its_authorizer_to_hold_the_permission() -> None:
    assert flags(merge_cash_movement(None, cash(1), KNOWS)) == []
    assert flags(merge_cash_movement(None, cash(1, created_by=WAITER), KNOWS)) == [
        SyncFlag.permission_missing
    ]
    authorized = cash(1, created_by=WAITER, authorized_by=CASHIER)
    assert flags(merge_cash_movement(None, authorized, KNOWS)) == []


def test_a_close_whose_difference_is_not_its_own_is_stored_right_and_flagged() -> None:
    right = p.ShiftClose(
        at=shift_close(10).at, by=CASHIER, counted_cash=149000, expected_cash=150000,
        difference=-1000,
    )  # fmt: skip
    wrong = right.model_copy(update={"difference": 1000})  # the sign flipped
    first = merge_shift(None, shift(t=10, close=wrong), KNOWS)
    assert first.result.outcome is PushOutcome.applied
    assert first.result.flags == [SyncFlag.totals_mismatch]
    assert first.document is not None and first.document.close == right
    # the same push again: nothing changes, whichever close sorts first
    again = merge_shift(first.document, shift(t=10, close=wrong), KNOWS)
    assert again.result.outcome is PushOutcome.unchanged
    assert again.result.flags == [SyncFlag.totals_mismatch]
    # a close that adds up raises nothing
    assert flags(merge_shift(None, shift(t=10, close=right), KNOWS)) == []
