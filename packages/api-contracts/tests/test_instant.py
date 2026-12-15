"""#989: an instant of a POS document has an upper limit (year 2200), so every client's double
still tells two times a microsecond apart (a double does, up to about the year 2248)."""

import pytest
from pydantic import TypeAdapter, ValidationError

from tamal_contracts import pos as p
from tamal_contracts.common import Instant

PAYMENT = {
    "id": "00000000-0000-0000-0000-000000000001",
    "check_id": "00000000-0000-0000-0000-000000000002",
    "shift_id": "00000000-0000-0000-0000-000000000003",
    "method": "cash",
    "amount": 1000,
    "tip": 0,
    "created_at": "2026-12-01T14:00:00-06:00",
    "created_by": "00000000-0000-0000-0000-000000000004",
    "device_id": "00000000-0000-0000-0000-000000000005",
}


def test_a_payment_far_in_the_future_is_refused() -> None:
    p.Payment.model_validate(PAYMENT)
    with pytest.raises(ValidationError, match="2200"):
        p.Payment.model_validate({**PAYMENT, "created_at": "2300-01-01T00:00:00Z"})


def test_the_limit_is_the_end_of_2199() -> None:
    adapter = TypeAdapter(Instant)
    adapter.validate_python("2199-12-31T23:59:59.999999Z")
    with pytest.raises(ValidationError):
        adapter.validate_python("2200-01-01T00:00:00Z")
    with pytest.raises(ValidationError):
        adapter.validate_python("2199-12-31T23:59:59-06:00")  # 2200-01-01T05:59:59Z
