"""Held sales and the Tamal start date (contract v0.6, section 5.9): the models carry the
answers to ERMO's two rules (decided 2026-12-08, `ownerdate` and `warn`; the enum keeps
`from_first_pairing`), and refuse rows that contradict themselves."""

import datetime as dt
from typing import Any
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode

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


def test_a_shift_row_may_be_held_by_totals_mismatch_with_its_own_line() -> None:
    row: dict[str, Any] = {
        "shift_id": str(UUID(int=3)), "location_id": str(UUID(int=2)),
        "business_date": "2026-12-01", "status": "closed", "opening_float": 100000,
        "counted_cash": 115000, "received": [], "change_seq": 4, "can_act": True,
        "held_because": "totals_mismatch", "why_es": s.WHY_SHIFT_RECOUNT_ES,
    }  # fmt: skip
    item = s.ShiftReviewItem.model_validate(row)
    assert item.held_because is s.HoldCause.totals_mismatch
    assert s.WHY_SHIFT_RECOUNT_ES != s.WHY_SHIFT_ES
    with pytest.raises(ValidationError):
        s.ShiftReviewItem.model_validate(row | {"held_because": "price_changed"})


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


def test_a_held_merge_says_clearing_moves_the_products_and_the_payment_stays() -> None:
    """#456 (proposed wording): a manager who clears the row must not expect the payment to
    move with the products."""
    text = s.WHY_ES[s.HoldCause.merged_into]
    # The products move only when both orders are paid and the order they end in counts (#485):
    # a target that is held, or the middle of a chain whose end is open, keeps them here.
    assert "y está cobrada" in text  # this order; the next one in a chain need not be paid
    # "completa": an end order with an unknown item counts, but not whole, so the products stay.
    assert "si es de esta sucursal y cuenta completa en tus reportes; si no, se quedan aquí" in text
    assert "la cuenta final de la unión" in text  # the end of a chain, not the next order
    assert len(text) <= 300
    assert "El pago se queda aquí" in text


def test_a_merged_away_row_says_the_order_keeps_its_payment() -> None:
    text = s.WHY_ES[s.ReviewReason.merged_away]
    # A merge whose lines never moved has no payment: the line must not promise one.
    assert "si lo tiene, su pago" in text
    assert "cancelaciones" in text and "Márcala como vista" in text


def test_a_sale_charged_off_the_menu_price_is_held_and_cleared_like_any_hold() -> None:
    """#310 (ERMO, 2026-12-10, "Flag any change"): the push's `price_changed` flag holds the
    sale; the row is cleared like any other hold, and its Spanish line says why."""
    from tamal_contracts.pos import SyncFlag

    assert SyncFlag.price_changed.value == s.HoldCause.price_changed.value == "price_changed"
    held = s.SalesReviewItem.model_validate(
        _item(held_because="price_changed", why_es=s.why_es(s.ReviewReason.held,
                                                            s.HoldCause.price_changed))
    )  # fmt: skip
    assert held.action is s.ReviewAction.clear
    assert "precio" in held.why_es and "menú" in held.why_es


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


def test_a_re_count_in_progress_names_its_days() -> None:
    """v0.11 (#394): while the days a move hands over are re-counted, the read says which."""
    days = {"recounting_from": "2026-11-28", "recounting_to": "2026-12-01"}
    text = s.recounting_es(dt.date(2026, 11, 28), DAY)
    row = s.LocationCutover.model_validate(_cutover(**days, recounting_es=text))
    assert (row.recounting_from, row.recounting_to) == (dt.date(2026, 11, 28), DAY)
    assert s.LocationCutover.model_validate(_cutover()).recounting_from is None


@pytest.mark.parametrize(
    "first, last, days",
    [
        (DAY, DAY, "del 1 de diciembre"),
        (dt.date(2026, 12, 1), dt.date(2026, 12, 3), "del 1 al 3 de diciembre"),
        (dt.date(2026, 11, 28), dt.date(2026, 12, 3), "del 28 de noviembre al 3 de diciembre"),
        (
            dt.date(2026, 12, 30),
            dt.date(2027, 1, 2),
            "del 30 de diciembre de 2026 al 2 de enero de 2027",
        ),
    ],
)
def test_the_re_counted_days_read_as_spanish(first: dt.date, last: dt.date, days: str) -> None:
    assert s.days_es(first, last) == days
    assert s.recounting_es(first, last) == (
        f"Estamos recalculando las ventas {days} por el cambio de fecha de inicio. Las cifras "
        "de esos días pueden cambiar mientras tanto."
    )


@pytest.mark.parametrize(
    "extra",
    [
        {"recounting_from": "2026-12-01"},  # a start with no end
        {"recounting_to": "2026-12-01"},
        {"recounting_from": "2026-12-02", "recounting_to": "2026-12-01", "recounting_es": "Sí."},
        {"recounting_from": "2026-12-01", "recounting_to": "2026-12-01"},  # no Spanish line
        {"recounting_es": "Estamos recalculando."},  # a line with no days
    ],
)
def test_a_re_count_that_contradicts_itself_is_refused(extra: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        s.LocationCutover.model_validate(_cutover(**extra))


def test_too_many_orders_is_deprecated_and_never_answered() -> None:
    """v0.11 (#395): no move is refused for its size since TM-314. The value stays until the
    next breaking change, so a client that knows it still parses."""
    assert ErrorCode.too_many_orders in ErrorCode
    assert "`too_many_orders` is deprecated" in " ".join((ErrorCode.__doc__ or "").split())


def test_removing_the_date_is_sent_on_purpose() -> None:
    assert s.CutoverUpdate.model_validate({"cutover_date": None}).cutover_date is None
    assert s.CutoverUpdate.model_validate({"cutover_date": "2026-12-01"}).cutover_date == DAY
    with pytest.raises(ValidationError):
        s.CutoverUpdate.model_validate({})
