"""#293: a push that brings another opening or another close of a stored shift raises
`sync_conflict` on the shift, and the flag stays (contract 03 v0.8, section 5.1 rule 6 and
section 5.2). The stored shift keeps its first opening and its earliest close, whichever device
arrives first; the shift report is summed from them, in centavos."""

import datetime as dt
from dataclasses import replace
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CASHIER, CTX, MANAGER, STRANGER, WAITER, at, shift, shift_close, uid

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, business_date, merge_push, merge_shift
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shift_values import opening_of

CONFLICT = [SyncFlag.sync_conflict]
OWNER_TABLET, HOSTILE_TABLET = UUID(int=20), UUID(int=21)


def _merged(stored: p.Shift | None, pushed: p.Shift) -> p.Shift:
    document = merge_shift(stored, pushed, CTX).document
    assert document is not None
    return document


OPENINGS: list[dict[str, Any]] = [
    {"device_id": HOSTILE_TABLET},
    {"opened_at": at(-60)},
    {"opened_by": WAITER},
    {"opening_float": 1},
]


@pytest.mark.parametrize("other", OPENINGS, ids=lambda o: next(iter(o)))
def test_another_opening_is_flagged_and_the_first_one_is_kept(other: dict[str, Any]) -> None:
    first = shift()
    later = shift(t=10, **other)
    merged = merge_shift(first, later, CTX)
    assert merged.result.outcome is PushOutcome.merged
    assert merged.result.flags == CONFLICT
    kept = first.model_copy(update={"updated_at": at(10), "flags": CONFLICT})
    assert merged.document is not None
    assert merged.document.model_copy(update={"received": []}) == kept
    # round 2: the other opening is not lost, it is in `received` (test_shift_values.py)
    assert [r.opening for r in merged.document.received] == [opening_of(later)]
    # the other order of arrival: the other opening is kept, and the flag is the same
    assert _merged(later, first).flags == CONFLICT


def test_another_close_is_flagged_and_the_earliest_close_stands() -> None:
    early = shift(t=10, close=shift_close(10, 150000))
    late = shift(t=20, close=shift_close(20, 99999, by=MANAGER))
    one_way = _merged(_merged(None, early), late)
    other_way = _merged(_merged(None, late), early)
    # the same shift and the same values received; who brought each first is not the point here
    assert one_way.model_copy(update={"received": []}) == other_way.model_copy(
        update={"received": []}
    )
    assert [r.close for r in one_way.received if r.close] == [early.close, late.close]
    assert one_way.close == early.close and one_way.flags == CONFLICT
    # a close at the same instant that differs only in the count is another close too
    recount = shift(t=10, close=shift_close(10, 150001))
    assert _merged(early, recount).flags == CONFLICT


def test_the_first_push_and_a_first_close_raise_nothing() -> None:
    opened = merge_shift(None, shift(), CTX)
    assert opened.result.outcome is PushOutcome.applied and opened.result.flags == []
    closed = merge_shift(opened.document, shift(t=10, close=shift_close(10)), CTX)
    assert closed.result.outcome is PushOutcome.merged and closed.result.flags == []
    # a device that still holds it open brings no other close
    stale = merge_shift(closed.document, shift(t=30), CTX)
    assert stale.result.flags == []


@pytest.mark.parametrize("close", [None, shift_close(10)], ids=["open", "closed"])
def test_an_identical_re_push_is_unchanged_and_raises_nothing(close: p.ShiftClose | None) -> None:
    document = shift(t=10, close=close)
    first = merge_shift(None, document, CTX)
    again = merge_shift(first.document, document, CTX)
    assert again.result.outcome is PushOutcome.unchanged and again.result.flags == []
    assert again.document == first.document


def test_an_adjusted_business_date_is_not_another_opening() -> None:
    mexico = replace(
        CTX, business_date_of=lambda at: business_date(at, "America/Mexico_City", dt.time(5))
    )
    device_says = shift(business_date=dt.date(2026, 11, 30))
    stored = merge_shift(None, device_says, mexico).document
    assert stored is not None and stored.business_date == dt.date(2026, 12, 1)
    again = merge_shift(stored, device_says, mexico)
    assert again.result.outcome is PushOutcome.unchanged
    assert again.result.flags == [SyncFlag.business_date_adjusted]


def test_a_recomputed_difference_is_not_another_close() -> None:
    right = shift(t=10, close=shift_close(10, 150000))
    assert right.close is not None
    wrong = right.model_copy(update={"close": right.close.model_copy(update={"difference": 7})})
    merged = merge_shift(right, wrong, CTX)
    assert SyncFlag.sync_conflict not in merged.result.flags
    assert merged.document is not None and merged.document.close == right.close


def test_the_flag_stays_after_a_matching_re_push() -> None:
    first = shift()
    flagged = _merged(first, shift(t=10, opened_by=WAITER))
    assert flagged.flags == CONFLICT
    # the device that sent the stored opening pushes it again, and then closes the shift
    again = merge_shift(flagged, first.model_copy(update={"updated_at": at(10)}), CTX)
    assert again.result.outcome is PushOutcome.unchanged and again.result.flags == CONFLICT
    closed = merge_shift(flagged, shift(t=20, close=shift_close(20)), CTX)
    assert closed.result.outcome is PushOutcome.merged and closed.result.flags == CONFLICT
    # the flag a device sends is still ignored
    assert merge_shift(None, shift(flags=CONFLICT), CTX).result.flags == []


def test_a_hostile_tablet_that_pushes_first_does_not_take_the_opening_silently() -> None:
    """The case of #293: a tablet of the location pushes the owner's shift id first, with its own
    opening and an early close; the owner's tablet then pushes the real opening."""
    hostile = shift(
        t=5, device_id=HOSTILE_TABLET, opened_by=STRANGER, opening_float=0,
        close=shift_close(5, 0, by=STRANGER),
    )  # fmt: skip
    owner = shift(t=10, device_id=OWNER_TABLET, opened_by=CASHIER, opening_float=150000)

    def push(document: p.Shift, stored: list[p.Shift]) -> p.Shift:
        device = document.device_id
        request = PushRequest(
            device_id=device,
            location_id=document.location_id,
            sent_at=at(30),
            shifts=as_json([document]),
        )
        ctx = replace(CTX, device_id=device, received_at=at(30))
        merged = merge_push(request, StoredDocuments(shifts={s.id: s for s in stored}), ctx)
        (kept,) = merged.shifts
        return kept

    stored = push(hostile, [])
    assert stored.flags == []
    kept = push(owner, [stored])
    assert kept.flags == CONFLICT
    assert (kept.device_id, kept.opened_by, kept.opening_float) == (HOSTILE_TABLET, STRANGER, 0)
    # a copied opening with an earlier close is caught at the owner's own close
    copied = owner.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(1, 0, by=STRANGER)}
    )
    owners_close = owner.model_copy(
        update={
            "status": p.ShiftStatus.closed,
            "close": shift_close(50, 150000),
            "updated_at": at(50),
        }
    )
    assert push(owners_close, [push(copied, [])]).flags == CONFLICT


def test_the_report_of_a_flagged_shift_sums_the_kept_opening_and_close() -> None:
    kept = shift(t=10, opening_float=150000, close=shift_close(10, 150500))
    other = shift(t=20, opening_float=1, close=shift_close(20, 99999, by=MANAGER))
    flagged = _merged(kept, other)
    report = shift_report(
        flagged, [], [], location_name="Centro", names={CASHIER: "Ana"}, shifts=[]
    )
    assert report.shift == flagged and report.shift.flags == CONFLICT
    assert report.cashier_name == "Ana"
    assert report.expected_cash == 150000
    assert (report.counted_cash, report.difference) == (150500, 500)
    assert report.shift.id == uid(8, 1)
