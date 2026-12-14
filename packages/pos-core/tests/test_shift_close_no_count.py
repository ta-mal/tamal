"""TM-718 (a): a shift close that carries no count is stored and flagged, never refused.

A close is a fact that already happened on a tablet: dropping it would leave the server's shift
open for ever, so (as for an order) the server keeps it and says it needs a person. The tablet
always sends the denominations it counted, so a close with none is a device that did not count
(rows that do not add up to `counted_cash` are not checked: a recount may change the total
and keep its rows)."""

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


def test_a_close_with_rows_raises_nothing_and_a_counted_zero_drawer_too() -> None:
    rows = [p.DenominationCount(denomination=50000, count=3)]
    assert merge_shift(None, shift(t=10, close=close(rows, 150000)), KNOWS).result.flags == []
    zero = [p.DenominationCount(denomination=50000, count=0)]
    assert merge_shift(None, shift(t=10, close=close(zero, 0)), KNOWS).result.flags == []


def test_a_cleared_flag_is_not_raised_again_by_a_replay_of_the_same_close() -> None:
    """#732: a manager clears the flag; a tablet that retries the old close changes nothing."""
    bare = shift(t=10, close=close([], 150000))
    stored = merge_shift(None, bare, KNOWS).document
    assert stored is not None and stored.flags == [SyncFlag.totals_mismatch]
    cleared = stored.model_copy(update={"flags": []})
    repeat = merge_shift(cleared, bare, KNOWS)
    assert repeat.result.outcome is PushOutcome.unchanged
    assert repeat.result.flags == []


def test_a_cleared_wrong_difference_is_not_raised_again_by_a_replay() -> None:
    rows = [p.DenominationCount(denomination=50000, count=3)]
    wrong = shift(t=10, close=close(rows, 150000))
    assert wrong.close is not None
    wrong = wrong.model_copy(update={"close": wrong.close.model_copy(update={"difference": 700})})
    stored = merge_shift(None, wrong, KNOWS).document
    assert stored is not None and stored.flags == [SyncFlag.totals_mismatch]
    repeat = merge_shift(stored.model_copy(update={"flags": []}), wrong, KNOWS)
    assert repeat.result.outcome is PushOutcome.unchanged
    assert repeat.result.flags == []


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
