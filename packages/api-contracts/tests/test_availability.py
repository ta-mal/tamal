"""#1244: the proof of a manager's mark of a dish is for this dish, this value and this clock."""

import datetime as dt
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import pin
from tamal_contracts.availability import (
    AVAILABILITY_PROOF_SUBJECTS,
    ItemAvailabilityRequest,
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
    assert set(AVAILABILITY_PROOF_SUBJECTS) == {"item_sold_out", "item_available"}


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
