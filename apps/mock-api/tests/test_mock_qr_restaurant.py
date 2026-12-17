"""#870: the restaurant's side of pay at the table on the mock (contract section 9): table
tokens, the payment account, a refund, the webhook, and how the routes are described."""

import datetime as dt
from typing import Any
from uuid import uuid4

from qr_rig import LOC, bill, client, open_table, push, settle, start, stored

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.identity import PairResponse
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.qr_pay import (
    GuestCheckoutStarted,
    PaymentAccount,
    PaymentAccountOnboarding,
    QrPayStatus,
    QrRefund,
    TablePayToken,
)
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys

SPEC: dict[str, Any] = app.openapi()
GUEST_OPS = {"get_guest_bill", "start_guest_checkout", "get_guest_checkout"}
PROOF = "A" * 43 + "="
NEW_PROOF = "B" * 42 + "E="


def _op(operation_id: str) -> dict[str, Any]:
    for item in SPEC["paths"].values():
        for op in item.values():
            if op["operationId"] == operation_id:
                return dict(op)
    raise AssertionError(operation_id)


def test_a_new_token_ends_the_old_one_and_revoking_ends_it_too() -> None:
    order, first = open_table()
    assert order.table_id is not None
    path = f"/v1/locations/{LOC}/tables/{order.table_id}/pay-token"
    answer = client.post(path)
    assert answer.headers["cache-control"] == "no-store"
    made = TablePayToken.model_validate(answer.json())
    assert made.url == f"https://tamal.app/m#{made.token}" and made.token != first
    assert bill(first).status_code == 401 and bill(made.token).status_code == 200
    listed = client.get(f"/v1/locations/{LOC}/pay-tokens").json()["items"]
    assert str(order.table_id) in {row["table_id"] for row in listed}
    assert all(set(row) == {"table_id", "created_at"} for row in listed)  # never the token
    assert client.delete(path).status_code == 204
    assert bill(made.token).status_code == 401
    assert client.delete(path).status_code == 204  # revoking nothing is fine


def test_a_token_of_another_location_is_not_found() -> None:
    answer = client.post(f"/v1/locations/{uuid4()}/tables/{uuid4()}/pay-token")
    assert answer.status_code == 404


def test_the_payment_account_is_read_connected_and_switched() -> None:
    path = f"/v1/locations/{LOC}/payment-account"
    account = PaymentAccount.model_validate(client.get(path).json())
    assert account.status.value == "ready" and account.blockers == []
    onboarding = PaymentAccountOnboarding.model_validate(
        client.post(path, json={"provider": "stripe"}).json()
    )
    assert onboarding.onboarding_url.startswith("https://")
    assert client.post(path, json={"return_url": "https://evil.example"}).status_code == 422
    assert client.patch(path, json={"qr_pay_enabled": True}).json()["qr_pay_enabled"] is True


def test_whether_qr_pay_is_on_is_read_with_catalog_read_and_changed_with_settings_manage() -> None:
    """#900: a manager (catalog.read, no settings.manage) reads the flag from `/qr-pay`; the
    account, and every write, stay with settings.manage."""
    path = f"/v1/locations/{LOC}/qr-pay"
    read = _op("get_qr_pay_status")
    assert read["x-permission"] == "catalog.read"
    assert _op("get_payment_account")["x-permission"] == "settings.manage"
    assert _op("update_payment_account")["x-permission"] == "settings.manage"
    assert {m for m in SPEC["paths"]["/v1/locations/{id}/qr-pay"]} == {"get"}
    before = QrPayStatus.model_validate(client.get(path).json())
    assert str(before.location_id) == LOC
    assert set(client.get(path).json()) == {"location_id", "qr_pay_enabled"}  # never the account
    account = f"/v1/locations/{LOC}/payment-account"
    try:
        client.patch(account, json={"qr_pay_enabled": not before.qr_pay_enabled})
        assert client.get(path).json()["qr_pay_enabled"] is (not before.qr_pay_enabled)
    finally:
        client.patch(account, json={"qr_pay_enabled": before.qr_pay_enabled})
    assert client.get(f"/v1/locations/{uuid4()}/qr-pay").status_code == 404
    assert client.post(path).status_code == 405
    assert client.patch(path, json={"qr_pay_enabled": True}).status_code == 405


def test_a_manager_holds_catalog_read_but_not_settings_manage() -> None:
    assert Permission.catalog_read in ROLE_PERMISSIONS[Role.manager]
    assert Permission.settings_manage not in ROLE_PERMISSIONS[Role.manager]


def _paid_by_qr() -> tuple[p.Order, p.Payment]:
    order, token = open_table()
    answer = GuestCheckoutStarted.model_validate(start(token, order.checks[0].id).json())
    settle(str(answer.checkout.id), "captured")
    merged = stored(order.id)
    return merged, merged.payments[0]


def _refund(payment_id: object, key: str | None = None, **body: Any) -> Any:
    sent = {
        "authorized_by": str(demo.MARISOL),
        "authorization_proof": PROOF,
        "at": dt.datetime.now(dt.UTC).isoformat(),
        **body,
    }
    return client.post(
        f"/v1/pos/qr-payments/{payment_id}/refund",
        json=sent,
        headers={"Idempotency-Key": key or str(uuid4())},
    )


def test_a_manager_refunds_a_qr_payment_whole_once() -> None:
    order, payment = _paid_by_qr()
    path = f"/v1/pos/qr-payments/{payment.id}/refund"
    assert client.get(path).status_code == 404  # no refund yet
    answer = _refund(payment.id)
    assert answer.status_code == 202, answer.text
    refund = QrRefund.model_validate(answer.json())
    assert (refund.payment_id, refund.order_id, refund.amount) == (
        payment.id,
        order.id,
        payment.amount,
    )
    assert refund.state.value == "refunded"  # the mock's provider confirms at once
    # One live refund per payment: another request, under any key, is the same refund.
    assert _refund(payment.id).json() == answer.json()
    assert client.get(path).json() == answer.json()
    # Asking again still takes a manager's fresh PIN: without one nothing is answered.
    assert _refund(payment.id, authorized_by=str(demo.BETO)).status_code == 403
    (reversed_,) = stored(order.id).payments
    assert reversed_.reversal is not None and reversed_.reversal.reason_code == "qr_refund"
    assert reversed_.reversal.authorized_by == demo.MARISOL
    assert reversed_.reversal.authorization_proof == PROOF


def test_a_paired_tablet_proves_the_refund_with_its_own_subject() -> None:
    """A reversal's proof (which a device pushes) never asks for money back."""
    _, payment = _paid_by_qr()
    paired = client.post(
        "/v1/devices/pair",
        json={
            "code": ALWAYS_PAIRS,
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": "r" * 42 + "w",
        },
    )
    assert paired.status_code == 201, paired.text
    pairing = PairResponse.model_validate(paired.json())
    key = proof_keys(pin.unb64(pairing.verifier_key_b64))[demo.MARISOL]
    at = dt.datetime.now(dt.UTC)
    headers = {"Authorization": f"Bearer {pairing.device_token}", "Idempotency-Key": str(uuid4())}

    def asked(subject: str) -> Any:
        message = pin.authorization_message(
            demo.MARISOL, pairing.device.id, subject, payment.id, at
        )
        body = {
            "authorized_by": str(demo.MARISOL),
            "authorization_proof": pin.prove(key, message),
            "at": at.isoformat(),
        }
        return client.post(f"/v1/pos/qr-payments/{payment.id}/refund", json=body, headers=headers)

    assert asked("reversal").status_code == 403
    assert asked("qr_refund").status_code == 202


def test_a_provider_that_refuses_leaves_the_payment_standing_and_a_new_ask_starts_again() -> None:
    """#908: a developer's way to see `failed` (a hidden note; the real provider decides)."""
    order, payment = _paid_by_qr()
    path = f"/v1/pos/qr-payments/{payment.id}/refund"
    answer = _refund(payment.id, note="mock-provider-refuses")
    assert answer.status_code == 202, answer.text
    assert QrRefund.model_validate(answer.json()).state.value == "requested"
    assert client.get(path).json()["state"] == "failed"
    (standing,) = stored(order.id).payments
    assert standing.reversal is None
    # After a `failed` one, a new ask starts a new refund, and the mock's provider confirms.
    again = _refund(payment.id, authorization_proof=NEW_PROOF)
    assert again.json()["state"] == "refunded"
    assert again.json()["id"] != answer.json()["id"]
    (reversed_,) = stored(order.id).payments
    assert reversed_.reversal is not None


def test_a_refund_proof_counts_once_even_after_a_refused_refund() -> None:
    """#935: the PIN proof of a refund the provider refused starts nothing a second time."""
    order, payment = _paid_by_qr()
    path = f"/v1/pos/qr-payments/{payment.id}/refund"
    refused = _refund(payment.id, note="mock-provider-refuses")
    assert refused.status_code == 202, refused.text
    assert client.get(path).json()["state"] == "failed"
    # The same proof again (a retry of the same PIN entry, any key): no new refund.
    replay = _refund(payment.id)
    assert (replay.status_code, replay.json()["error"]["code"]) == (422, "validation_error")
    assert client.get(path).json()["id"] == refused.json()["id"]
    (standing,) = stored(order.id).payments
    assert standing.reversal is None
    # A manager who types the PIN again makes a new proof, and that one is taken.
    fresh = _refund(payment.id, authorization_proof=NEW_PROOF)
    assert fresh.json()["state"] == "refunded"


def test_a_qr_payment_reversed_some_other_way_is_not_refunded() -> None:
    order, payment = _paid_by_qr()
    reversal = p.PaymentReversal(at=payment.created_at, by=demo.MARISOL, reason_code="error")
    reversed_ = payment.model_copy(update={"reversal": reversal})
    push(compute_order(order.model_copy(update={"payments": [reversed_]})))
    refused = _refund(payment.id)
    assert (refused.status_code, refused.json()["error"]["code"]) == (
        409,
        "payment_already_reversed",
    )


def test_only_a_qr_payment_by_a_manager_with_a_fresh_pin_is_refunded() -> None:
    order, payment = _paid_by_qr()
    waiter = _refund(payment.id, authorized_by=str(demo.ANA))
    assert (waiter.status_code, waiter.json()["error"]["code"]) == (403, "forbidden")
    old = (dt.datetime.now(dt.UTC) - dt.timedelta(minutes=6)).isoformat()
    assert _refund(payment.id, at=old).status_code == 422
    assert _refund(uuid4()).status_code == 404
    card = p.Payment(
        id=uuid4(),
        check_id=order.checks[0].id,
        shift_id=demo.SHIFT,
        method=p.PaymentMethod.card,
        amount=100,
        created_at=order.updated_at,
        created_by=demo.BETO,
        device_id=demo.DEVICE_2,
    )
    push(compute_order(order.model_copy(update={"payments": [*order.payments, card]})))
    refused = _refund(card.id)
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "not_a_qr_payment")


def test_a_webhook_without_the_providers_signature_is_refused() -> None:
    path = "/v1/webhooks/payments/stripe"
    refused = client.post(path, content=b"{}")
    assert refused.status_code == 400
    assert refused.json()["error"]["code"] == "webhook_signature_invalid"
    signed = client.post(path, content=b"{}", headers={"Stripe-Signature": "t=1,v1=x"})
    assert signed.status_code == 204
    assert client.post("/v1/webhooks/payments/paypal", content=b"{}").status_code == 422


def test_guest_routes_take_the_table_token_and_list_only_what_they_answer() -> None:
    schemes = SPEC["components"]["securitySchemes"]
    assert schemes["tableToken"] == {
        "type": "apiKey",
        "in": "header",
        "name": "Tamal-Table-Token",
        "description": schemes["tableToken"]["description"],
    }
    for operation in GUEST_OPS:
        op = _op(operation)
        assert op["security"] == [{"tableToken": []}, {"payLink": []}]  # TM-905: or a pay link
        assert "x-permission" not in op
        assert {"402", "403", "426"} & set(op["responses"]) == set(), operation
        assert {"401", "429", "503"} <= set(op["responses"]), operation


def test_the_restaurant_routes_say_who_may_call_them() -> None:
    expected = {
        "create_table_pay_token": "catalog.write",
        "revoke_table_pay_token": "catalog.write",
        "list_table_pay_tokens": "catalog.read",
        "get_payment_account": "settings.manage",
        "connect_payment_account": "settings.manage",
        "update_payment_account": "settings.manage",
    }
    for operation, permission in expected.items():
        assert _op(operation)["x-permission"] == permission, operation
    refund = _op("refund_qr_payment")
    assert refund["security"] == [{"deviceAuth": []}] and "202" in refund["responses"]
    assert "security" not in _op("receive_payment_webhook")
