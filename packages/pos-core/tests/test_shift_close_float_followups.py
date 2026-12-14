"""#841 (follow-ups of #718, contract v0.43): the float a close was summed from.

A close that names a float the shift never had is stored and flagged `totals_mismatch`; two closes
at one instant are ordered the same whichever arrives first; a close an older client echoes
without the float is the same close.
"""

import datetime as dt
from uuid import UUID

import pytest
from pos_documents import CTX, at, shift, shift_close

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_shift
from tamal_pos_core.shift_values import same_close

OTHER_DEVICE = UUID(int=21)


def _close(t: float, summed_from: int | None, counted: int = 140000) -> p.ShiftClose:
    close = shift_close(t, counted)
    return close.model_copy(
        update={"opening_float": summed_from, "expected_cash": counted, "difference": 0}
    )


def _flags(merged_document: p.Shift | None) -> list[SyncFlag]:
    assert merged_document is not None
    return list(merged_document.flags)


def test_a_close_with_a_float_the_shift_never_had_is_stored_and_flagged() -> None:
    result = merge_shift(None, shift(t=10, close=_close(10, 999900)), CTX)
    document = result.document
    assert document is not None and document.close is not None
    assert document.close.opening_float == 999900  # stored as sent, never refused
    assert SyncFlag.totals_mismatch in document.flags


def test_a_close_summed_from_the_float_the_shift_opened_with_is_not_flagged() -> None:
    result = merge_shift(None, shift(t=10, close=_close(10, 150000)), CTX)
    assert SyncFlag.totals_mismatch not in _flags(result.document)


def test_a_close_with_no_float_is_not_flagged_for_it() -> None:
    result = merge_shift(None, shift(t=10, close=_close(10, None)), CTX)
    assert SyncFlag.totals_mismatch not in _flags(result.document)


def test_a_close_summed_from_a_float_a_person_cleared_is_not_flagged() -> None:
    held = shift(t=5).model_copy(
        update={
            "resolution": p.ShiftResolution(
                at=at(6), by=UUID(int=99), opening_float=140000, counted_cash=None
            )
        }
    )
    stored = merge_shift(None, shift(t=5), CTX).document
    assert stored is not None
    stored = stored.model_copy(update={"resolution": held.resolution})
    result = merge_shift(stored, shift(t=10, close=_close(10, 140000)), CTX)
    assert SyncFlag.totals_mismatch not in _flags(result.document)


def test_a_close_summed_from_a_float_another_device_opened_with_is_not_flagged() -> None:
    first = shift(t=5)
    stored = merge_shift(None, first, CTX).document
    assert stored is not None
    other = merge_shift(
        stored, first.model_copy(update={"device_id": OTHER_DEVICE, "opening_float": 130000}), CTX
    ).document
    assert other is not None
    result = merge_shift(other, shift(t=10, close=_close(10, 130000)), CTX)
    assert SyncFlag.totals_mismatch not in _flags(result.document)


def test_the_flag_is_raised_once_when_the_close_first_arrives() -> None:
    stored = merge_shift(None, shift(t=10, close=_close(10, 999900)), CTX).document
    assert stored is not None
    cleared = stored.model_copy(
        update={"flags": [f for f in stored.flags if f is not SyncFlag.totals_mismatch]}
    )
    again = merge_shift(cleared, shift(t=11, close=_close(10, 999900)), CTX)
    assert SyncFlag.totals_mismatch not in _flags(again.document)


@pytest.mark.parametrize("first_float", [140000, 150000])
def test_two_closes_at_one_instant_stand_the_same_whichever_comes_first(first_float: int) -> None:
    """The float is part of the tie-break (the close that sorts first as text stands), and the
    pushed close's float may sort before or after the stored one's."""
    low, high = _close(10, 140000), _close(10, 150000)
    one, two = (low, high) if first_float == 140000 else (high, low)
    stored = merge_shift(None, shift(t=10, close=one), CTX).document
    merged = merge_shift(stored, shift(t=11, close=two), CTX).document
    assert merged is not None and merged.close is not None
    assert merged.close.opening_float == 140000
    assert SyncFlag.sync_conflict in merged.flags
    kept = [r.close.opening_float for r in merged.received if r.close]
    assert sorted(f for f in kept if f is not None) == [140000, 150000]


def test_a_close_pushed_again_without_the_float_is_the_same_close() -> None:
    stored = merge_shift(None, shift(t=10, close=_close(10, 150000)), CTX).document
    assert stored is not None
    echo = _close(10, None)
    again = merge_shift(stored, shift(t=11, close=echo), CTX)
    assert again.document is not None
    assert SyncFlag.sync_conflict not in again.document.flags
    assert again.document.close is not None and again.document.close.opening_float == 150000


def test_same_close_ignores_a_missing_float_but_not_a_different_one() -> None:
    with_float, without = _close(10, 150000), _close(10, None)
    assert same_close(with_float, without) and same_close(without, with_float)
    assert not same_close(with_float, _close(10, 140000))
    assert not same_close(without, _close(11, None))
    assert not same_close(with_float, _close(10, 150000, counted=130000))
    assert isinstance(at(0), dt.datetime)
