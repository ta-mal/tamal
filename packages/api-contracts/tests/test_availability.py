"""#1244: the proof of a manager's mark of a dish is for this dish, this value and this clock."""

import datetime as dt
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import pin
from tamal_contracts.availability import (
    AVAILABILITY_PROOF_SUBJECTS,
    ItemAvailabilityRequest,
    SoldOutUntil,
    proof_subject,
)

STAFF = UUID("11111111-1111-4111-8111-111111111111")
DEVICE = UUID("22222222-2222-4222-8222-222222222222")
ITEM = UUID("33333333-3333-4333-8333-333333333333")
AT = dt.datetime(2026, 12, 20, 18, 0, tzinfo=dt.UTC)
KEY = bytes(range(32))
PROOF = "A" * 43 + "="


def test_the_subject_says_which_way_the_mark_goes() -> None:
    assert proof_subject(False) == "item_sold_out" and proof_subject(True) == "item_available"
    assert set(AVAILABILITY_PROOF_SUBJECTS) == {
        "item_sold_out",
        "item_available",
        "item_sold_out_kept",
    }


def test_por_hoy_is_the_default_and_a_kept_mark_signs_its_own_subject_1728() -> None:
    """#1728: an older app's mark (no `until`) means "Por hoy"; a proof of "Por hoy" cannot be
    sent again as "Hasta que lo quite"."""
    body = ItemAvailabilityRequest(
        is_available=False, changed_at=AT, authorized_by=STAFF, authorization_proof=PROOF
    )
    assert body.until is SoldOutUntil.day_end
    assert proof_subject(False, SoldOutUntil.day_end) == "item_sold_out"
    assert proof_subject(False, SoldOutUntil.removed) == "item_sold_out_kept"
    assert proof_subject(True, SoldOutUntil.removed) == "item_available"
    day = pin.authorization_message(STAFF, DEVICE, proof_subject(False), ITEM, AT)
    kept = pin.authorization_message(
        STAFF, DEVICE, proof_subject(False, SoldOutUntil.removed), ITEM, AT
    )
    assert not pin.verify(KEY, kept, pin.prove(KEY, day))


def test_a_proof_of_one_mark_checks_for_nothing_else() -> None:
    out = pin.authorization_message(STAFF, DEVICE, proof_subject(False), ITEM, AT)
    proof = pin.prove(KEY, out)
    assert pin.verify(KEY, out, proof)
    for other in (
        pin.authorization_message(STAFF, DEVICE, proof_subject(True), ITEM, AT),  # the other way
        pin.authorization_message(STAFF, DEVICE, "void", ITEM, AT),  # a void's subject
        pin.authorization_message(STAFF, DEVICE, proof_subject(False), STAFF, AT),  # another dish
        pin.authorization_message(STAFF, DEVICE, proof_subject(False), ITEM, AT.replace(hour=19)),
        pin.authorization_message(ITEM, DEVICE, proof_subject(False), ITEM, AT),  # another person
    ):
        assert not pin.verify(KEY, other, proof)


def test_a_request_needs_a_clock_and_a_proof_and_refuses_extra_fields() -> None:
    body = {
        "is_available": False,
        "changed_at": AT.isoformat(),
        "authorized_by": str(STAFF),
        "authorization_proof": PROOF,
    }
    assert ItemAvailabilityRequest.model_validate(body).is_available is False
    for broken in (
        {k: v for k, v in body.items() if k != "changed_at"},
        {**body, "authorization_proof": "short"},
        {**body, "changed_at": "2026-12-20T18:00:00"},  # no zone
        {**body, "extra": 1},
    ):
        with pytest.raises(ValidationError):
            ItemAvailabilityRequest.model_validate(broken)


SESSION = {
    "id": "44444444-4444-7444-8444-444444444444",
    "staff_id": str(STAFF),
    "device_id": str(DEVICE),
    "started_at": AT.isoformat(),
    "proof": PROOF,
}


def test_a_cook_marks_with_their_own_pin_session_and_no_managers_proof() -> None:
    """#1664 (proposed, "cocina-agota"): a person who holds `pos.sold_out` sends the PIN session
    they typed their PIN in, in place of a manager's `authorized_by` and proof."""
    body = {"is_available": False, "changed_at": AT.isoformat(), "pin_session": SESSION}
    parsed = ItemAvailabilityRequest.model_validate(body)
    assert parsed.pin_session is not None and parsed.pin_session.staff_id == STAFF
    assert parsed.authorized_by is None and parsed.authorization_proof is None


def test_a_mark_carries_one_way_of_saying_who_never_both_nor_neither() -> None:
    manager = {"authorized_by": str(STAFF), "authorization_proof": PROOF}
    base = {"is_available": True, "changed_at": AT.isoformat()}
    for broken in (
        base,  # nobody
        {**base, **manager, "pin_session": SESSION},  # both
        {**base, "authorized_by": str(STAFF)},  # a manager with no proof
        {**base, "authorization_proof": PROOF},  # a proof of nobody
        {**base, "pin_session": SESSION, "authorized_by": str(STAFF)},
    ):
        with pytest.raises(ValidationError):
            ItemAvailabilityRequest.model_validate(broken)
