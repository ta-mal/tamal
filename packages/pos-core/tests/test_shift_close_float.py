"""#718: a close records the opening float its `expected_cash` was summed from (contract v0.43,
`ShiftClose.opening_float`). It is part of the close, so it is set once with it: the earliest
close stands with its own float, and a close that differs only in that float is another close."""

from pos_documents import CTX, MANAGER, at, shift, shift_close

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_shift


def _close(t: float, summed_from: int | None, *, by_manager: bool = False) -> p.ShiftClose:
    close = shift_close(t, 140000) if not by_manager else shift_close(t, 140000, by=MANAGER)
    return close.model_copy(update={"opening_float": summed_from})


def test_a_close_from_before_v0_43_has_no_float() -> None:
    assert shift_close(10).opening_float is None
    sent = shift_close(10).model_dump(mode="json")
    del sent["opening_float"]
    assert p.ShiftClose.model_validate(sent).opening_float is None


def test_the_earliest_close_stands_with_the_float_it_was_summed_from() -> None:
    early = shift(t=10, close=_close(10, 140000))
    late = shift(t=20, close=_close(20, 150000, by_manager=True))
    for first, second in ((early, late), (late, early)):
        stored = merge_shift(None, first, CTX).document
        merged = merge_shift(stored, second, CTX).document
        assert merged is not None and merged.close is not None
        assert merged.close.at == at(10)
        assert merged.close.opening_float == 140000


def test_a_close_that_differs_only_in_its_float_is_another_close() -> None:
    stored = merge_shift(None, shift(t=10, close=_close(10, 140000)), CTX).document
    again = merge_shift(stored, shift(t=11, close=_close(10, 140000)), CTX)
    assert again.document is not None and SyncFlag.sync_conflict not in again.document.flags
    other = merge_shift(stored, shift(t=12, close=_close(10, 150000)), CTX)
    assert other.document is not None and other.document.close is not None
    assert SyncFlag.sync_conflict in other.document.flags
    assert other.document.close.opening_float == 140000
    assert [r.close.opening_float for r in other.document.received if r.close] == [140000, 150000]
