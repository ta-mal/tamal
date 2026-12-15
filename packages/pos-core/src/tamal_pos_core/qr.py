"""Pay at the table by QR (#879, contract section 5.10): which facts only the server may make.

A device never writes a `qr` payment, a `qr_checkout_*` event or a reversal of a `qr` payment.
One that arrives in a device's push, new to the server, is kept and flagged
`permission_missing`. The same facts sent back as pulled are not new, so they raise nothing.
"""

from tamal_contracts.pos import Order, OrderEventKind, PaymentMethod, SyncFlag
from tamal_pos_core.context import PushContext
from tamal_pos_core.flags import state_flags_of_order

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
                facts.add(("reversal", payment.id, payment.reversal.model_dump_json()))
    facts |= {("event", event.id) for event in order.events if event.kind in QR_EVENTS}
    return facts


def made_by_a_device(stored: Order | None, merged: Order) -> bool:
    """The merge brings a QR fact the server did not have."""
    return bool(qr_facts(merged) - qr_facts(stored))


def kept_from_a_device(stored: Order | None, merged: Order, ctx: PushContext) -> bool:
    """A device's QR fact was flagged `permission_missing` when it arrived, and the order still
    holds QR facts: the flag stays, since a later push finds the fact already stored and can no
    longer tell whose it was. Only a flag that nothing in the stored document explains is kept:
    one that a missing permission or a reopening with no event still explains clears with it,
    so the flags do not depend on which device arrived first. A person's clearance lifts the
    kept one (section 5.9)."""
    return (
        stored is not None
        and SyncFlag.permission_missing in stored.flags
        and SyncFlag.permission_missing not in state_flags_of_order(stored, ctx)
        and bool(qr_facts(merged))
    )
