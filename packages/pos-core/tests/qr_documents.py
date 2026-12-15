"""Builders for the pay-at-the-table tests (#879): the QR payment and events the server makes."""

from dataclasses import replace
from uuid import UUID

from pos_documents import CTX, ITEMS, STAFF, at, event, payment

from tamal_contracts import pos as p
from tamal_contracts.permissions import Permission

QR_ACTOR = UUID(int=15)
"""The location's system actor ("Pago con QR"): holds only `pos.pay`."""
QR_DEVICE = UUID(int=30)
"""The location's system device ("QR")."""
QR_STAFF = {**STAFF, QR_ACTOR: frozenset({Permission.pos_pay})}
KNOWS = replace(CTX, staff=QR_STAFF, menu_item_ids=ITEMS)
"""What the real caller hands over: the staff list holds the system actor."""


def qr_payment(n: int, amount: int, *, tip: int = 0, t: float = 5) -> p.Payment:
    """A payment as the server writes it at the capture decision."""
    made = payment(n, amount, method="qr", tip=tip, t=t)
    return made.model_copy(
        update={"created_by": QR_ACTOR, "device_id": QR_DEVICE, "reference": "pi_test_1"}
    )


def qr_event(n: int, kind: str = "qr_checkout_started", *, t: float = 4) -> p.OrderEvent:
    made = event(n, kind, t=t, by=QR_ACTOR)
    return made.model_copy(update={"device_id": QR_DEVICE})


def system_reversal(reason: str, *, t: float = 6) -> p.PaymentReversal:
    return p.PaymentReversal(at=at(t), by=QR_ACTOR, reason_code=reason)
