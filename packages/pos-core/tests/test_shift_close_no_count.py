"""TM-718 (a): a shift close that carries no count is stored and flagged, never refused.

A close is a fact that already happened on a tablet: dropping it would leave the server's shift
open for ever, so (as for an order) the server keeps it and says it needs a person. The tablet
always sends the denominations it counted, so a close with none, or whose denominations do not
add up to its `counted_cash`, is a device that is wrong about its own count."""

from dataclasses import replace

from pos_documents import CASHIER, CTX, ITEMS, STAFF, at, shift, shift_close

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_shift

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def close(counted: list[p.DenominationCount], counted_cash: int) -> p.ShiftClose:
    return p.ShiftClose(
        at=at(10), by=CASHIER, counted=counted, counted_cash=counted_cash,
        expected_cash=counted_cash, difference=0,
    )  # fmt: skip


def test_a_close_with_no_denominations_is_stored_and_flagged() -> None:
    merged = merge_shift(None, shift(t=10, close=close([], 150000)), KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.totals_mismatch]
    assert merged.document is not None
    assert merged.document.status is p.ShiftStatus.closed
    assert merged.document.close is not None and merged.document.close.counted_cash == 150000


def test_a_close_whose_denominations_do_not_add_up_is_flagged() -> None:
    rows = [p.DenominationCount(denomination=50000, count=2)]  # 1000.00
    merged = merge_shift(None, shift(t=10, close=close(rows, 150000)), KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.totals_mismatch]


def test_a_close_that_adds_up_raises_nothing_and_a_counted_zero_drawer_too() -> None:
    rows = [p.DenominationCount(denomination=50000, count=3)]
    assert merge_shift(None, shift(t=10, close=close(rows, 150000)), KNOWS).result.flags == []
    zero = [p.DenominationCount(denomination=50000, count=0)]
    assert merge_shift(None, shift(t=10, close=close(zero, 0)), KNOWS).result.flags == []


def test_the_flag_stays_when_the_same_close_is_pushed_again() -> None:
    first = merge_shift(None, shift(t=10, close=shift_close(10)), KNOWS)
    assert first.document is not None
    again = merge_shift(first.document, shift(t=10, close=shift_close(10)), KNOWS)
    assert again.result.outcome is PushOutcome.unchanged
    assert again.result.flags == []
    bare = shift(t=10, close=close([], 150000))
    stored = merge_shift(None, bare, KNOWS)
    repeat = merge_shift(stored.document, bare, KNOWS)
    assert repeat.result.outcome is PushOutcome.unchanged
    assert repeat.result.flags == [SyncFlag.totals_mismatch]
