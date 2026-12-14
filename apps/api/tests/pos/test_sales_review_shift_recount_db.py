"""#732 (contract v0.35): a shift closed with no count is a `shift` row of the review list.

A close with no denominations (or a difference that does not add up) is stored and flagged
`totals_mismatch` (#718). It is listed with the held shifts as "recount needed" and cleared the
same way: the person says which float and count stand. A shift that also has `sync_conflict` is
listed as that one (it is the first cause); one clearance settles both flags.
"""

from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import at
from review_rig import LUPITA, OWNER, Review, error, review
from test_sales_review_shift_db import CLEARED, FLOAT, OWN, held_shift, seq_of
from test_shift_conflict_db import SENT, closed, opened

from tamal_contracts import pos as p
from tamal_contracts import sales_review as s

pytestmark = [pytest.mark.db]
__all__ = ["review"]

COUNTED = 115000


def flags_of(review: Review, shift_id: UUID) -> list[str]:
    flags: list[str] = review.one("select flags from public.pos_shift where id = %s", shift_id)
    return flags


def bare_close(review: Review, *, closer: UUID | None = None) -> tuple[p.Shift, int]:
    """A shift closed with a count and no denominations: flagged `totals_mismatch` only."""
    rig = review.rig
    device, cashier = rig.device(), closer or rig.person("cashier")
    rig.push(device, sessions=[rig.session(device, cashier, at(-40))])
    shift = closed(opened(uuid4(), device, cashier, FLOAT, rig), 60, cashier, COUNTED)
    shift = shift.model_copy(
        update={"close": shift.close.model_copy(update={"counted": []}) if shift.close else None}
    )
    (result,) = rig.push(device, shifts=[shift], sent=SENT).results
    assert result.flags == [p.SyncFlag.totals_mismatch]
    return shift, seq_of(review, shift.id)


def test_a_close_with_no_count_is_listed_as_a_recount(review: Review) -> None:
    shift, seq = bare_close(review)
    item = s.ShiftReviewItem.model_validate(review.rows(OWNER)[shift.id])
    assert (item.reason, item.held_because) == (s.ReviewReason.held, s.HoldCause.totals_mismatch)
    assert (item.opening_float, item.counted_cash, item.change_seq) == (FLOAT, COUNTED, seq)
    assert (item.can_act, item.why_es) == (True, s.WHY_SHIFT_RECOUNT_ES)
    assert item.why_es != s.WHY_SHIFT_ES


def test_a_clean_close_is_not_listed(review: Review) -> None:
    rig = review.rig
    device, cashier = rig.device(), rig.person("cashier")
    rig.push(device, sessions=[rig.session(device, cashier, at(-40))])
    shift = closed(opened(uuid4(), device, cashier, FLOAT, rig), 60, cashier, COUNTED)
    (result,) = rig.push(device, shifts=[shift], sent=SENT).results
    assert result.flags == []
    assert shift.id not in review.rows(OWNER)


def test_the_owner_clears_a_recount_and_the_flag_goes(review: Review) -> None:
    shift, seq = bare_close(review)
    picked: dict[str, Any] = {"opening_float": FLOAT, "counted_cash": COUNTED}
    assert shift.id in review.rows(OWNER)
    done = review.clear_shift(OWNER, shift.id, seq, **picked)
    assert done.status_code == 200, done.text
    assert flags_of(review, shift.id) == []
    assert shift.id not in review.rows(OWNER)
    (cleared,) = review.audit(CLEARED, shift.id)
    assert cleared[0] == OWNER and cleared[1]["counted_cash"] == COUNTED
    again = review.clear_shift(OWNER, shift.id, seq + 1, **picked)
    assert error(again)[:2] == (409, "not_held")


def test_a_tablet_sending_the_cleared_close_again_does_not_list_it_again(review: Review) -> None:
    rig = review.rig
    shift, seq = bare_close(review)
    picked: dict[str, Any] = {"opening_float": FLOAT, "counted_cash": COUNTED}
    assert review.clear_shift(OWNER, shift.id, seq, **picked).status_code == 200
    device: UUID = review.one("select device_id from public.pos_shift where id = %s", shift.id)
    (result,) = rig.push(device, shifts=[shift], sent=SENT).results
    assert (result.outcome.value, result.flags) == ("unchanged", [])
    assert flags_of(review, shift.id) == [] and shift.id not in review.rows(OWNER)


def test_a_recount_can_stand_at_another_count_with_a_reason(review: Review) -> None:
    shift, seq = bare_close(review)
    other: dict[str, Any] = {"opening_float": FLOAT, "counted_cash": COUNTED + 500}
    assert shift.id in review.rows(OWNER)
    assert error(review.clear_shift(OWNER, shift.id, seq, **other))[:2] == (422, "validation_error")
    done = review.clear_shift(OWNER, shift.id, seq, reason="Contamos otra vez", **other)
    assert done.status_code == 200, done.text
    assert flags_of(review, shift.id) == []


def test_the_person_who_closed_it_may_not_clear_it(review: Review) -> None:
    mine = review.linked_staff(LUPITA)
    shift, seq = bare_close(review, closer=mine)
    row = review.rows(LUPITA)[shift.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, s.CANNOT_CLEAR_OWN_ES)
    picked: dict[str, Any] = {"opening_float": FLOAT, "counted_cash": COUNTED}
    assert error(review.clear_shift(LUPITA, shift.id, seq, **picked))[:2] == (403, OWN)
    assert flags_of(review, shift.id) == ["totals_mismatch"]


def test_a_shift_with_both_flags_is_listed_as_the_conflict_and_one_clearance_settles_both(
    review: Review,
) -> None:
    shift, seq = held_shift(review)
    review.admin.execute(
        "update public.pos_shift set flags = array_append(flags, 'totals_mismatch') where id = %s",
        (shift.id,),
    )
    seq = seq_of(review, shift.id)
    item = s.ShiftReviewItem.model_validate(review.rows(OWNER)[shift.id])
    assert item.held_because is s.HoldCause.sync_conflict and item.why_es == s.WHY_SHIFT_ES
    done = review.clear_shift(OWNER, shift.id, seq, opening_float=FLOAT, counted_cash=COUNTED)
    assert done.status_code == 200, done.text
    assert flags_of(review, shift.id) == []


def test_an_open_shift_is_never_a_recount(review: Review) -> None:
    rig = review.rig
    device, cashier = rig.device(), rig.person("cashier")
    rig.push(device, sessions=[rig.session(device, cashier, at(-40))])
    shift = opened(uuid4(), device, cashier, FLOAT, rig)
    rig.push(device, shifts=[shift], sent=SENT)
    assert shift.id not in review.rows(OWNER)
