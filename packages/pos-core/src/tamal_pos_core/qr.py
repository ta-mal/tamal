"""Pay at the table by QR (#879, contract section 5.10): which facts only the server may make.

A device never writes a `qr` payment, a `qr_checkout_*` event or a reversal of a `qr` payment.
One that arrives in a device's push, new to the server, is kept and flagged
`permission_missing` and marked `device_qr_fact`, a sticky flag that carries the hold (#903): the
hold ends with that mark and no other cause can keep it. The same facts sent back as pulled are not
new, so they raise nothing.
"""

import datetime as dt

from tamal_contracts.pos import Order, OrderEventKind, PaymentMethod

QR_REFUND_REASON = "qr_refund"
"""`PaymentReversal.reason_code` of a manager's refund of a QR payment (section 9)."""

QR_EVENTS = frozenset({OrderEventKind.qr_checkout_started, OrderEventKind.qr_checkout_ended})


def qr_facts(order: Order | None) -> set[tuple[object, ...]]:
    """The QR facts an order holds, each named by kind and id (a reversal by its payment's id
    and its content)."""
    if order is None:
        return set()
    facts: set[tuple[object, ...]] = set()
    for payment in order.payments:
        if payment.method is PaymentMethod.qr:
            facts.add(("payment", payment.id))
            if payment.reversal is not None:
                # By content: a device's reversal dated before the server's refund wins the
                # merge (the earliest stands) and must read as a new fact, not as the old one.
                # (the instant in UTC: the same one written with another offset is the same fact)
                same = payment.reversal.model_copy(
                    update={"at": payment.reversal.at.astimezone(dt.UTC)}
                )
                facts.add(("reversal", payment.id, same.model_dump_json()))
    facts |= {("event", event.id) for event in order.events if event.kind in QR_EVENTS}
    return facts


def made_by_a_device(stored: Order | None, merged: Order) -> bool:
    """The merge brings a QR fact the server did not have."""
    return bool(qr_facts(merged) - qr_facts(stored))
