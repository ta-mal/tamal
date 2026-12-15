"""Pay at the table by QR (#879, contract section 5.10): which facts only the server may make.

A device never writes a `qr` payment, a `qr_checkout_*` event or a reversal of a `qr` payment.
One that arrives in a device's push, new to the server, is kept and flagged
`permission_missing`. The same facts sent back as pulled are not new, so they raise nothing.
"""

from tamal_contracts.pos import Order, OrderEventKind, PaymentMethod, SyncFlag

QR_REFUND_REASON = "qr_refund"
"""`PaymentReversal.reason_code` of a manager's refund of a QR payment (section 9)."""

QR_EVENTS = frozenset({OrderEventKind.qr_checkout_started, OrderEventKind.qr_checkout_ended})


def qr_facts(order: Order | None) -> set[tuple[str, object]]:
    """The QR facts an order holds, each named by kind and id (a reversal by its payment's)."""
    if order is None:
        return set()
    facts: set[tuple[str, object]] = set()
    for payment in order.payments:
        if payment.method is PaymentMethod.qr:
            facts.add(("payment", payment.id))
            if payment.reversal is not None:
                facts.add(("reversal", payment.id))
    facts |= {("event", event.id) for event in order.events if event.kind in QR_EVENTS}
    return facts


def made_by_a_device(stored: Order | None, merged: Order) -> bool:
    """The merge brings a QR fact the server did not have."""
    return bool(qr_facts(merged) - qr_facts(stored))


def kept_from_a_device(stored: Order | None, merged: Order) -> bool:
    """A device's QR fact was flagged `permission_missing` when it arrived, and the order still
    holds QR facts: the flag stays (a later push of the same order finds the fact already
    stored, so it can no longer tell whose it was). It never clears by itself; a person's
    clearance lifts it (section 5.9)."""
    return (
        stored is not None
        and SyncFlag.permission_missing in stored.flags
        and bool(qr_facts(merged))
    )
