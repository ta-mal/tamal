"""TM-870, contract v0.47.0 (proposed): the pay-at-table models (contract section 9)."""

import base64
import datetime as dt
import secrets
from decimal import Decimal as D
from typing import Any
from uuid import uuid4

import pytest
from pydantic import BaseModel, ValidationError

from tamal_contracts import API_VERSION
from tamal_contracts import qr_pay as q
from tamal_contracts.common import ErrorCode
from tamal_contracts.pos import OrderEventKind, PaymentMethod
from tamal_contracts.sync import PosSettings

NOW = dt.datetime(2026, 12, 14, 14, 0, tzinfo=dt.UTC)
PROOF = base64.b64encode(bytes(32)).decode()


def _check(**changes: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "id": str(uuid4()),
        "seq": 1,
        "subtotal": 50000,
        "discount": 0,
        "tax": 8000,
        "total": 58000,
        "paid": 0,
        "due": 58000,
        "tip_options": [{"pct": "10", "amount": 5800}],
        "max_tip": 17400,
        "can_pay": True,
        "cannot_pay": None,
    }
    return {**base, **changes}


def test_the_version_names_pay_at_table() -> None:
    assert tuple(int(n) for n in API_VERSION.split(".")) >= (0, 47, 0)


def test_qr_is_a_payment_method_and_the_two_events_exist() -> None:
    assert PaymentMethod("qr") is PaymentMethod.qr
    assert OrderEventKind("qr_checkout_started") is OrderEventKind.qr_checkout_started
    assert OrderEventKind("qr_checkout_ended") is OrderEventKind.qr_checkout_ended


def test_the_events_data_shapes() -> None:
    started = q.QrCheckoutStartedData.model_validate(
        {
            "checkout_id": str(uuid4()),
            "check_id": str(uuid4()),
            "amount": 58000,
            "tip": 5800,
            "hold_until": NOW.isoformat(),
        }
    )
    assert started.amount == 58000
    with pytest.raises(ValidationError):
        q.QrCheckoutStartedData.model_validate({**started.model_dump(), "amount": 0})
    with pytest.raises(ValidationError):  # money is whole centavos, never a string or float
        q.QrCheckoutStartedData.model_validate({**started.model_dump(), "tip": "58.00"})
    with pytest.raises(ValidationError):
        q.QrCheckoutStartedData.model_validate(
            {**started.model_dump(), "hold_until": "2026-12-14T14:00:00"}
        )
    ended = q.QrCheckoutEndedData(checkout_id=uuid4(), outcome=q.QrCheckoutOutcome.expired)
    assert ended.outcome.value == "expired"
    with pytest.raises(ValidationError):
        q.QrCheckoutEndedData.model_validate({"checkout_id": str(uuid4()), "outcome": "open"})


def test_pos_settings_carry_the_qr_numbers_off_by_default() -> None:
    fields = PosSettings.model_fields
    assert fields["qr_pay_enabled"].default is False
    assert fields["qr_pay_hold_seconds"].default == 600
    assert fields["qr_pay_device_window_seconds"].default == 1800
    assert fields["qr_pay_fresh_seconds"].default == 90
    assert fields["qr_system_actor_id"].default is None
    assert fields["qr_system_device_id"].default is None


def test_a_token_is_128_random_bits_in_one_spelling() -> None:
    for _ in range(50):
        q.TablePayToken(
            table_id=uuid4(),
            token=secrets.token_urlsafe(16),
            url="https://tamal.app/m#x",
            created_at=NOW,
        )
    good = secrets.token_urlsafe(16)
    for bad in (good[:-1], good + "A", "+" + good[1:], good[:-1] + "B", "=" * 22):
        with pytest.raises(ValidationError):
            q.TablePayToken(
                table_id=uuid4(), token=bad, url="https://tamal.app/m#x", created_at=NOW
            )


def test_a_check_says_why_it_cannot_be_paid_exactly_when_it_cannot() -> None:
    q.GuestCheck.model_validate(_check())
    blocked = q.GuestCheck.model_validate(_check(can_pay=False, cannot_pay="nothing_due"))
    assert blocked.cannot_pay is q.GuestPayBlock.nothing_due
    with pytest.raises(ValidationError):
        q.GuestCheck.model_validate(_check(can_pay=False))
    with pytest.raises(ValidationError):
        q.GuestCheck.model_validate(_check(cannot_pay="stale"))


def test_a_table_with_nothing_open_shows_nothing() -> None:
    bill: dict[str, Any] = {
        "state": "none",
        "restaurant_name": "Taquería",
        "location_name": "Centro",
        "table_label": "4",
        "fresh": True,
        "as_of": NOW.isoformat(),
    }
    assert q.GuestBill.model_validate(bill).checks == []
    with pytest.raises(ValidationError):
        q.GuestBill.model_validate({**bill, "checks": [_check()]})
    with pytest.raises(ValidationError):
        q.GuestBill.model_validate({**bill, "total": 100})


def test_a_guest_line_is_a_decimal_quantity_and_whole_centavos() -> None:
    line = q.GuestBillLine.model_validate(
        {"name": "Taco", "qty": "1.5", "check_id": None, "discount": 0, "amount": 3000}
    )
    assert line.qty == D("1.5")
    assert line.model_dump(mode="json")["qty"] == "1.5"


def test_a_guest_never_sends_the_amount() -> None:
    assert set(q.GuestCheckoutStart.model_fields) == {"check_id", "tip"}
    with pytest.raises(ValidationError):
        q.GuestCheckoutStart.model_validate({"check_id": str(uuid4()), "amount": 1})
    with pytest.raises(ValidationError):
        q.GuestCheckoutStart.model_validate({"check_id": str(uuid4()), "tip": -1})


def test_a_checkout_has_a_receipt_only_when_captured_and_a_url_only_when_open() -> None:
    base: dict[str, Any] = {
        "id": str(uuid4()),
        "check_id": str(uuid4()),
        "state": "open",
        "amount": 58000,
        "tip": 0,
        "hold_until": NOW.isoformat(),
        "checkout_url": "https://checkout.stripe.com/c/pay/cs_test",
        "receipt": None,
    }
    q.GuestCheckout.model_validate(base)
    receipt = {
        "code": "K7P2QX",
        "paid_at": NOW.isoformat(),
        "amount": 58000,
        "tip": 0,
        "restaurant_name": "Taquería",
        "table_label": "4",
    }
    q.GuestCheckout.model_validate(
        {**base, "state": "captured", "checkout_url": None, "receipt": receipt}
    )
    with pytest.raises(ValidationError):
        q.GuestCheckout.model_validate({**base, "state": "captured", "checkout_url": None})
    with pytest.raises(ValidationError):
        q.GuestCheckout.model_validate({**base, "state": "expired"})
    with pytest.raises(ValidationError):
        q.GuestCheckout.model_validate({**base, "checkout_url": "http://checkout.example/x"})
    with pytest.raises(ValidationError):
        q.GuestReceipt.model_validate({**receipt, "code": "k7p2qx"})


def test_a_refund_needs_a_managers_proof() -> None:
    body = {"authorized_by": str(uuid4()), "authorization_proof": PROOF, "at": NOW.isoformat()}
    q.QrRefundRequest.model_validate(body)
    for missing in ("authorized_by", "authorization_proof", "at"):
        with pytest.raises(ValidationError):
            q.QrRefundRequest.model_validate({k: v for k, v in body.items() if k != missing})
    with pytest.raises(ValidationError):
        q.QrRefundRequest.model_validate({**body, "amount": 100})  # always the whole payment


def _models() -> list[type[BaseModel]]:
    return [v for v in vars(q).values() if isinstance(v, type) and issubclass(v, BaseModel)]


def _keys(schema: Any) -> set[str]:
    found: set[str] = set()
    if isinstance(schema, dict):
        found |= set(schema.get("properties", {}))
        for value in schema.values():
            found |= _keys(value)
    elif isinstance(schema, list):
        for value in schema:
            found |= _keys(value)
    return found


CARD_WORDS = ("card", "pan", "cvv", "cvc", "expiry", "exp_month", "wallet", "last4", "bin")
GUEST_FORBIDDEN = {
    "by",
    "created_by",
    "assigned_to",
    "opened_by",
    "authorized_by",
    "device_id",
    "note",
    "reference",
    "method",
    "phone",
    "rfc",
    "email",
    "display_name",
    "void",
}


def test_no_model_holds_card_data() -> None:
    for model in _models():
        for key in _keys(model.model_json_schema()):
            assert not any(word == part for word in CARD_WORDS for part in key.split("_")), (
                f"{model.__name__}.{key}"
            )


@pytest.mark.parametrize(
    "model", [q.GuestBill, q.GuestCheckout, q.GuestCheckoutStarted], ids=lambda m: m.__name__
)
def test_what_a_guest_sees_names_no_staff_device_or_other_payer(model: type[BaseModel]) -> None:
    assert _keys(model.model_json_schema()) & GUEST_FORBIDDEN == set()


def test_the_new_error_codes() -> None:
    for code in (
        "table_token_invalid",
        "qr_pay_disabled",
        "bill_stale",
        "nothing_due",
        "checkout_active",
        "too_many_checkouts",
        "webhook_signature_invalid",
        "not_a_qr_payment",
        "payment_already_reversed",
        "qr_pay_not_ready",
    ):
        assert ErrorCode(code).value == code
