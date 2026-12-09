"""Held sales and the Tamal start date (contract v0.6, section 5.9): the models carry either
answer to ERMO's two open rules, and refuse rows that contradict themselves."""

import datetime as dt
from typing import Any
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import sales_review as s

DAY = dt.date(2026, 12, 1)


def _item(**extra: Any) -> dict[str, Any]:
    return {
        "order_id": str(UUID(int=1)),
        "location_id": str(UUID(int=2)),
        "business_date": "2026-12-01",
        "folio": "B-0031",
        "status": "closed",
        "reason": "held",
        "held_because": "sync_conflict",
        "total": 18500,
        "paid": 18501,
        "counted_total": None,
        "change_seq": 7,
        "action": "clear",
        "can_act": True,
        "why_es": s.why_es(s.ReviewReason.held, s.HoldCause.sync_conflict),
        **extra,
    }


def _cutover(**extra: Any) -> dict[str, Any]:
    return {
        "location_id": str(UUID(int=2)),
        "status": "set",
        "cutover_date": "2026-12-01",
        "pos_counts_from": "2026-12-01",
        "first_paired_on": "2026-11-30",
        "sr_sales_until": "2026-11-29",
        "can_set": True,
        **extra,
    }


def test_a_held_sale_names_its_cause_and_the_version_to_clear() -> None:
    item = s.SalesReviewItem.model_validate(_item())
    assert item.action is s.ReviewAction.clear and item.change_seq == 7


@pytest.mark.parametrize(
    "extra",
    [
        {"held_because": None},  # held without a cause
        {"reason": "payments_differ"},  # a cause without a hold
        {"action": None, "can_act": False},  # a hold nobody can clear
        {"action": "acknowledge"},  # the wrong action for a hold
        {"can_act": False},  # refused without saying why
        {"cannot_act_es": "No."},  # a why with nothing refused
        {"held_because": "merged_into"},  # a merge with no target
        {"change_seq": 7.0},  # a version is an integer
        {"change_seq": -1},
        {"why_es": ""},
    ],
)
def test_a_review_row_that_contradicts_itself_is_refused(extra: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        s.SalesReviewItem.model_validate(_item(**extra))


def test_either_answer_on_who_may_clear_fits_the_row() -> None:
    allowed = s.SalesReviewItem.model_validate(_item())
    own_hold = s.SalesReviewItem.model_validate(
        _item(can_act=False, cannot_act_es=s.CANNOT_CLEAR_OWN_ES)
    )
    assert allowed.can_act and not own_hold.can_act


def test_the_own_hold_refusals_say_what_happened_and_who_can_do_it() -> None:
    """#347: the three lines `cannot_clear_own_hold` answers. The rule reads "took part" broadly
    (opening the order or a discount counts), and an order or a cash shift may be the row."""
    lines = (s.CANNOT_CLEAR_OWN_ES, s.UNVERIFIED_ES, s.UNLINKED_ES)
    assert "participaste" in s.CANNOT_CLEAR_OWN_ES and "cambiaste" not in s.CANNOT_CLEAR_OWN_ES
    assert "cuenta o una caja" in s.CANNOT_CLEAR_OWN_ES
    assert "confirmar quién" in s.UNVERIFIED_ES
    assert "PIN" in s.UNLINKED_ES and "sucursal" in s.UNLINKED_ES
    for line in lines:
        assert line.endswith("Pídeselo al dueño o a un administrador.")
        assert len(line) <= 300  # SpanishText
    assert len(set(lines)) == 3


def test_a_merged_away_row_is_acknowledged_and_names_its_target() -> None:
    item = s.SalesReviewItem.model_validate(
        _item(
            reason="merged_away",
            held_because=None,
            merged_into_order_id=str(UUID(int=3)),
            status="cancelled",
            total=0,
            paid=0,
            counted_total=0,
            action="acknowledge",
        )
    )
    assert item.action is s.ReviewAction.acknowledge


def test_only_held_and_merged_away_rows_ask_for_a_click() -> None:
    assert set(s.ACTION_OF) == {s.ReviewReason.held, s.ReviewReason.merged_away}
    item = s.SalesReviewItem.model_validate(
        _item(reason="refused", held_because=None, action=None, can_act=False)
    )
    assert item.action is None


def test_every_reason_and_cause_has_its_spanish_line() -> None:
    assert set(s.WHY_ES) == set(s.ReviewReason) - {s.ReviewReason.held} | set(s.HoldCause)
    assert all(0 < len(text) <= 300 for text in s.WHY_ES.values())


def test_either_answer_on_no_date_fits_the_read_model() -> None:
    warn = s.LocationCutover.model_validate(
        _cutover(
            status="not_set",
            cutover_date=None,
            pos_counts_from=None,
            warning_es=s.WARNING_NOT_SET_ES,
        )
    )
    autostart = s.LocationCutover.model_validate(
        _cutover(
            status="from_first_pairing",
            cutover_date=None,
            pos_counts_from="2026-11-30",
            warning_es=s.WARNING_FROM_FIRST_PAIRING_ES,
        )
    )
    assert warn.pos_counts_from is None and autostart.pos_counts_from == dt.date(2026, 11, 30)


@pytest.mark.parametrize(
    "extra",
    [
        {"cutover_date": None},  # set without a date
        {"pos_counts_from": "2026-12-02"},  # a set date is where POS starts
        {"status": "not_set", "cutover_date": None, "pos_counts_from": None},  # no warning
        {"status": "from_first_pairing", "cutover_date": None, "pos_counts_from": None},
        {"status": "not_set"},  # a date with no date status
        {"can_set": False},  # refused without saying why
        {"cannot_set_es": "No."},
    ],
)
def test_a_start_date_that_contradicts_itself_is_refused(extra: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        s.LocationCutover.model_validate(_cutover(**extra))


def test_removing_the_date_is_sent_on_purpose() -> None:
    assert s.CutoverUpdate.model_validate({"cutover_date": None}).cutover_date is None
    assert s.CutoverUpdate.model_validate({"cutover_date": "2026-12-01"}).cutover_date == DAY
    with pytest.raises(ValidationError):
        s.CutoverUpdate.model_validate({})
