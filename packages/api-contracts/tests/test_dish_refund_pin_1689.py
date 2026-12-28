"""#1689 (proposed, v0.165.0): the manager's PIN proof of a dish refund signs its money
(`pin.dish_refund_authorization_message`), and the shared vectors the tablet checks against."""

import datetime as dt
import json
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from build_vectors import REFUND_PIN_TARGET, build_refund_pin

from tamal_contracts import pin

VECTORS: list[dict[str, Any]] = json.loads(REFUND_PIN_TARGET.read_text(encoding="utf-8"))["cases"]


def test_the_refund_pin_vectors_file_is_current() -> None:
    assert REFUND_PIN_TARGET.read_text(encoding="utf-8") == build_refund_pin(), (
        "run tests/build_vectors.py"
    )


def _message(case: dict[str, Any], **swap: Any) -> bytes:
    parts: dict[str, Any] = {
        "order_id": UUID(case["order_id"]),
        "cycle": case["cycle"],
        "payment_id": UUID(case["payment_id"]),
        "shift_id": UUID(case["shift_id"]),
        "items": [(UUID(i["line_id"]), Decimal(i["qty"])) for i in case["items"]],
        "amount": case["amount"],
        "tip": case["tip"],
        "reason_code": case["reason_code"],
        # #1851: a part of a whole-bill refund signs its id too
        "whole_bill_id": None if case["whole_bill_id"] is None else UUID(case["whole_bill_id"]),
    } | swap
    return pin.dish_refund_authorization_message(
        UUID(case["staff_id"]),
        UUID(case["device_id"]),
        UUID(case["event_id"]),
        dt.datetime.fromisoformat(case["at"]),
        **parts,
    )


@pytest.mark.parametrize("case", VECTORS, ids=[c["pin"] for c in VECTORS])
def test_every_refund_vector_checks_and_no_other_refund_does(case: dict[str, Any]) -> None:
    key = pin.unb64(case["proof_key_b64"])
    message = _message(case)
    assert message.decode("ascii") == case["message"]
    assert pin.verify(key, message, case["proof"])
    # the same proof for a bigger amount, another tip, or one dish more does not check
    for swap in (
        {"amount": case["amount"] + 1},
        {"tip": case["tip"] + 1},
        {"items": [*_message_items(case), (UUID(int=1), Decimal(1))]},
        # #1851: a refund of its own and a part of a whole bill never share a proof
        {"whole_bill_id": UUID(int=2) if case["whole_bill_id"] is None else None},
    ):
        assert not pin.verify(key, _message(case, **swap), case["proof"])


def _message_items(case: dict[str, Any]) -> list[tuple[UUID, Decimal]]:
    return [(UUID(i["line_id"]), Decimal(i["qty"])) for i in case["items"]]


def test_a_quantity_is_signed_in_its_shortest_form() -> None:
    assert pin.short_decimal(Decimal("1.000")) == "1"
    assert pin.short_decimal(Decimal("0.250")) == "0.25"
    assert pin.short_decimal(Decimal("100")) == "100"
    assert pin.short_decimal(Decimal("012.50")) == "12.5"
