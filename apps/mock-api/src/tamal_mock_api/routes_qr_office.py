"""#870: the restaurant's side of pay at the table (contract section 9): table tokens, the
location's payment account, a manager's refund from a tablet, and the provider's webhook."""

import datetime as dt
from dataclasses import replace
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Request, Response

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.common import ErrorCode, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P
from tamal_contracts.qr_pay import (
    REFUND_PROOF_MAX_AGE,
    REFUND_PROOF_SUBJECT,
    CheckPayLink,
    PaymentAccount,
    PaymentAccountConnect,
    PaymentAccountOnboarding,
    PaymentAccountStatus,
    PaymentAccountUpdate,
    PaymentProvider,
    QrPayStatus,
    QrRefund,
    QrRefundRequest,
    QrRefundState,
    TablePayToken,
    TablePayTokenStatus,
)
from tamal_mock_api import demo
from tamal_mock_api.devices import DEVICES, Caller, proof_keys
from tamal_mock_api.kit import (
    ApiError,
    CursorParam,
    DeviceAuth,
    IdempotencyKey,
    Limit,
    device_bearer,
    forbidden,
    not_found,
    page,
    perm,
    user_bearer,
)
from tamal_mock_api.routes_qr_pay import QR, server_write
from tamal_mock_api.state import STATE
from tamal_pos_core.credit import net_dues

office = APIRouter(prefix="/v1", tags=["Pay at the table"], dependencies=[Depends(user_bearer)])
device = APIRouter(
    prefix="/v1/pos", tags=["Pay at the table"], dependencies=[Depends(device_bearer)]
)
webhooks = APIRouter(prefix="/v1/webhooks", tags=["Pay at the table"])

_REFUNDS: dict[UUID, QrRefund] = {}  # payment -> its latest refund
_USED_PROOFS: set[tuple[UUID, str]] = set()  # (payment, proof) of each refund taken
MOCK_REFUSAL_NOTE = "mock-provider-refuses"  # a refund with this note ends `failed` (not contract)
_SIGNATURE_HEADER = {
    PaymentProvider.stripe: "stripe-signature",
    PaymentProvider.mercado_pago: "x-signature",
}


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _here(location_id: UUID) -> None:
    if location_id != demo.LOC:
        raise not_found("location")


@office.post(
    "/locations/{id}/tables/{table_id}/pay-token",
    summary="Create or rotate a table's pay-at-table token",
    status_code=201,
    **perm(P.catalog_write),
)
def create_table_pay_token(
    id: UUID, table_id: UUID, response: Response, idempotency_key: IdempotencyKey = None
) -> TablePayToken:
    """Answers the token and the QR's text once (`Cache-Control: no-store`): the server keeps
    only its hash. The table's earlier token stops working at once. (The mock takes any table
    id, as its floor creates are not remembered.)"""
    _here(id)
    response.headers["Cache-Control"] = "no-store"
    return QR.issue(table_id)


@office.delete(
    "/locations/{id}/tables/{table_id}/pay-token",
    summary="Revoke a table's pay-at-table token",
    status_code=204,
    **perm(P.catalog_write),
)
def revoke_table_pay_token(id: UUID, table_id: UUID) -> Response:
    """The QR stops working at once. Revoking a table with no token is fine."""
    _here(id)
    QR.revoke(table_id)
    return Response(status_code=204)


@office.get(
    "/locations/{id}/pay-tokens",
    summary="Which tables have a live pay-at-table token",
    **perm(P.catalog_read),
)
def list_table_pay_tokens(
    id: UUID, limit: Limit = 100, cursor: CursorParam = None
) -> Page[TablePayTokenStatus]:
    _here(id)
    rows = [TablePayTokenStatus(table_id=t, created_at=at) for t, (_, at) in QR.issued.items()]
    return page(rows, limit, cursor)


def _account() -> PaymentAccount:
    return PaymentAccount(
        location_id=demo.LOC,
        provider=PaymentProvider.stripe,
        status=PaymentAccountStatus.ready,
        qr_pay_enabled=STATE.qr_pay_enabled,
    )


@office.get(
    "/locations/{id}/qr-pay",
    summary="Whether pay at the table is on at the location (no account details)",
    **perm(P.catalog_read),
)
def get_qr_pay_status(id: UUID) -> QrPayStatus:
    """#900: what a manager needs to know on the floor screen, without `settings.manage`."""
    _here(id)
    return QrPayStatus(location_id=demo.LOC, qr_pay_enabled=STATE.qr_pay_enabled)


@office.get(
    "/locations/{id}/payment-account",
    summary="The location's payment account and whether QR pay is on",
    **perm(P.settings_manage),
)
def get_payment_account(id: UUID) -> PaymentAccount:
    _here(id)
    return _account()


@office.post(
    "/locations/{id}/payment-account",
    summary="Connect or finish the location's payment account",
    **perm(P.settings_manage),
)
def connect_payment_account(id: UUID, body: PaymentAccountConnect) -> PaymentAccountOnboarding:
    """Answers the provider's onboarding page. Where it returns to is the server's own address,
    never one the caller sends. With an account already connected (the mock's is) the link is
    for that same account: this route never replaces it."""
    # TODO: #875 test on the real route that a connected account is never replaced (the mock's
    # account is fixed, so only the real one can show it).
    _here(id)
    return PaymentAccountOnboarding(
        onboarding_url="https://connect.stripe.com/setup/s/mock_onboarding", account=_account()
    )


@office.patch(
    "/locations/{id}/payment-account",
    summary="Turn pay at the table on or off",
    **perm(P.settings_manage),
)
def update_payment_account(id: UUID, body: PaymentAccountUpdate) -> PaymentAccount:
    """Turning it on is `409 qr_pay_not_ready` while `blockers` is not empty (the account not
    ready, a paired device's app too old for `qr`, tables without a token)."""
    _here(id)
    STATE.qr_pay_enabled = body.qr_pay_enabled
    return _account()


def _caller(auth: DeviceAuth, request: Request) -> Caller:
    """#1768: with the request's `X-Mock-Scope`, whose team (`roster.py`) it sees."""
    found = DEVICES.caller(auth.credentials if auth else None)
    return replace(found, scope=request.headers.get("x-mock-scope"))


def _qr_payment(payment_id: UUID) -> tuple[p.Order, p.Payment]:
    for _, order in STATE.orders.values():
        for payment in order.payments:
            if payment.id == payment_id:
                return order, payment
    raise not_found("payment")


@device.post(
    "/qr-payments/{payment_id}/refund",
    summary="A manager's full refund of a QR payment",
    status_code=202,
)
def refund_qr_payment(
    payment_id: UUID,
    body: QrRefundRequest,
    caller: Annotated[Caller, Depends(_caller)],
    idempotency_key: IdempotencyKey = None,
) -> QrRefund:
    """Online only. The manager (`pos.void`) types their PIN on this device for this payment
    (`authorization_proof`, subject `qr_refund`, at `at`, within 5 minutes of now). The server
    asks the provider for the whole amount and tip back, and writes the payment's reversal
    (reason `qr_refund`) when the provider confirms: the tablet sees it in a later pull. One
    live refund per payment: a later request, whatever its key, still needs the manager's
    fresh proof, then answers it and asks the provider nothing. The mock's provider confirms
    at once (`refunded`). `404`: a payment of another location, or none. `409`:
    `not_a_qr_payment`, `payment_already_reversed` (reversed some other way)."""
    order, payment = _qr_payment(payment_id)
    if payment.method is not p.PaymentMethod.qr:
        raise ApiError(
            409,
            ErrorCode.not_a_qr_payment,
            "not a QR payment",
            "Solo un pago con QR se reembolsa aquí.",
        )
    # #1768: anyone on the caller's team now (`roster.py`), with that team's proof keys
    held = STATE.roster.permissions(caller.scope).get(body.authorized_by)
    if held is None or P.pos_void not in held:
        raise forbidden()
    if abs(_now() - body.at) > REFUND_PROOF_MAX_AGE:
        raise ApiError(
            422, ErrorCode.validation_error, "at is too far from now", "Vuelve a escribir el PIN."
        )
    if caller.paired:
        message = pin.authorization_message(
            body.authorized_by, caller.device.id, REFUND_PROOF_SUBJECT, payment.id, body.at
        )
        key = proof_keys(caller.verifier_key, caller.scope).get(body.authorized_by)
        if key is not None:
            DEVICES.proof_gate(caller.device.id, body.authorized_by)  # #2190
        if key is None or not pin.verify(key, message, body.authorization_proof):
            if key is not None:
                DEVICES.proof_failed(caller.device.id, body.authorized_by)
            raise forbidden()
    live = _REFUNDS.get(payment_id)
    if live is not None and live.state is not QrRefundState.failed:
        return live
    if payment.reversal is not None:
        raise ApiError(
            409,
            ErrorCode.payment_already_reversed,
            "already reversed",
            "Este pago ya fue cancelado o reembolsado.",
        )
    # Each proof counts once: the one of a refund the provider refused starts no second ask.
    proof_key = (payment_id, body.authorization_proof)
    if proof_key in _USED_PROOFS:
        raise ApiError(
            422, ErrorCode.validation_error, "proof already used", "Vuelve a escribir el PIN."
        )
    _USED_PROOFS.add(proof_key)
    if body.note == MOCK_REFUSAL_NOTE:
        # A developer's way to see a refused refund (#908; the real provider decides): the ask is
        # taken as `requested`, the provider then refuses, and the payment stands.
        refusal = QrRefund(
            id=uuid4(),
            payment_id=payment.id,
            order_id=order.id,
            amount=payment.amount,
            tip=payment.tip,
            state=QrRefundState.failed,
            requested_at=_now(),
        )
        _REFUNDS[payment_id] = refusal
        return refusal.model_copy(update={"state": QrRefundState.requested})
    reversal = p.PaymentReversal(
        at=body.at,
        by=body.authorized_by,
        authorized_by=body.authorized_by,
        authorization_proof=body.authorization_proof,
        reason_code="qr_refund",
        note=body.note,
    )
    server_write(order, payments=(payment.model_copy(update={"reversal": reversal}),))
    refund = QrRefund(
        id=uuid4(),
        payment_id=payment.id,
        order_id=order.id,
        amount=payment.amount,
        tip=payment.tip,
        state=QrRefundState.refunded,
        requested_at=_now(),
    )
    _REFUNDS[payment_id] = refund
    return refund


@device.post(
    "/orders/{order_id}/checks/{check_id}/pay-link",
    summary="A one-time pay link for a check, for the pre-check's QR",
    status_code=201,
    responses={
        404: {"model": ErrorResponse, "description": "An order the server has not got open here."},
        409: {"model": ErrorResponse, "description": "`qr_pay_disabled` or `nothing_due`."},
    },
)
def create_check_pay_link(
    order_id: UUID,
    check_id: UUID,
    response: Response,
    caller: Annotated[Caller, Depends(_caller)],
) -> CheckPayLink:
    """TM-905 (decided by ERMO 2026-12-17). The tablet asks when it prints the pre-check of a
    check; the QR holds the answer's `url`, which is shown once. No amount is sent: the link
    is for what the check owes on the server's own copy (`net_dues`). One live link per check:
    a new one ends the earlier. It is tied to this restaurant, location, order and check,
    stops working after `PAY_LINK_TTL`, and is spent by the first checkout started with it.
    `404`: an order the server does not have open at this device's location (a tablet that has
    not pushed it yet), or a check not in its split. `409`: `qr_pay_disabled`, `nothing_due`.
    The tablet prints the pre-check without the QR on any answer but `201`.

    TODO: #905 the real route (Arturo, #871/#878): keep only the token's SHA-256; make it and
    the guest page's checkout start one transaction with the order locked, so a link is spent
    once; take the location from the device token, never from the order's id alone; limit asks
    per check (a tablet in a loop must not keep ending the printed link); log no token."""
    del caller  # the mock's one location; the real route takes the location from the device
    response.headers["Cache-Control"] = "no-store"
    stored = STATE.orders.get(order_id)
    order = stored[1] if stored is not None else None
    check = (
        next((c for c in order.checks if c.id == check_id and c.in_split), None) if order else None
    )
    if (
        order is None
        or order.status is not p.OrderStatus.open
        or order.location_id != demo.LOC
        or order.table_id is None
        or check is None
    ):
        raise not_found("check")
    if not STATE.qr_pay_enabled:
        raise ApiError(
            409,
            ErrorCode.qr_pay_disabled,
            "pay at the table is off",
            "Esta mesa no acepta pago con QR.",
        )
    owed = net_dues(order.checks)[check.id]
    if owed <= 0:
        raise ApiError(409, ErrorCode.nothing_due, "nothing is due", "Esta cuenta ya está pagada.")
    return QR.issue_link(order, check.id, owed)


@device.get("/qr-payments/{payment_id}/refund", summary="The refund of a QR payment")
def get_qr_refund(payment_id: UUID, caller: Annotated[Caller, Depends(_caller)]) -> QrRefund:
    """The payment's latest refund: `requested`, `refunded`, or `failed` (the provider said
    no; the payment stands, and a manager may ask again). `404` when it has none."""
    _qr_payment(payment_id)
    refund = _REFUNDS.get(payment_id)
    if refund is None:
        raise not_found("refund")
    return refund


@webhooks.post(
    "/payments/{provider}",
    summary="The payment provider's events",
    status_code=204,
    responses={400: {"model": ErrorResponse, "description": "`webhook_signature_invalid`."}},
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": {"type": "object"}}},
            "description": "The provider's own event, checked by its signature on the raw body.",
        }
    },
)
async def receive_payment_webhook(provider: PaymentProvider, request: Request) -> Response:
    """No login: the provider's signature over the raw body is the credential (5-minute replay
    window, each event stored once by its id). An event is matched to its checkout only by the
    provider's own ids, and acted on only after the server reads the payment back from the
    provider with the checkout's account. The mock checks only that a signature was sent, and
    acts on nothing."""
    await request.body()
    if not request.headers.get(_SIGNATURE_HEADER[provider]):
        raise ApiError(
            400, ErrorCode.webhook_signature_invalid, "missing or bad signature", "Firma inválida."
        )
    return Response(status_code=204)
