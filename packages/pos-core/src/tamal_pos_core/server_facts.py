"""Facts the server makes itself (#879, contract section 5.10): a guest's QR payment, its
events, a refund's reversal. They merge like any pushed fact, by id, so a repeat of a webhook
and the same facts coming back in a device's push end the same."""

import datetime as dt
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace
from uuid import UUID

from tamal_contracts.money import compute_order
from tamal_contracts.pos import Order, OrderEvent, Payment, PaymentReversal, Shift
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.merge import Merged, merge_order


def merge_server_facts(
    stored: Order,
    ctx: PushContext,
    *,
    payments: Sequence[Payment] = (),
    events: Sequence[OrderEvent] = (),
    reversals: Mapping[UUID, PaymentReversal] | None = None,
) -> Merged[Order]:
    """The stored order plus the server's own facts. Nothing is written: the caller stores
    what comes back, under the order's lock.

    No PIN proof is checked (`UNCHECKED`: the stored order was checked when it arrived, and
    the new facts are the server's), and no fact is flagged for being new. `ctx.staff` must hold
    the location's system actor (a person who may only `pos.pay`): the money rules and every
    other flag work unchanged, a check paid more than it owes or a live payment on a cancelled
    order included. A reversal the system actor writes (`capture_failed`, `provider_refund`) is
    held `permission_missing` since that actor does not hold `pos.void`: a person looks
    (decision proposed in #879). A reversal of a payment the order does not hold is the
    caller's mistake (`ValueError`); a reversal the payment already has keeps the earliest.
    """
    held = {payment.id: payment for payment in stored.payments}
    wanted = reversals or {}
    if missing := set(wanted) - set(held):
        raise ValueError(f"no payment {sorted(missing)[0]} to reverse on order {stored.id}")
    added = [payment for payment in payments if payment.id not in held]
    new_payments = [
        payment.model_copy(update={"reversal": wanted[payment.id]})
        if payment.id in wanted
        else payment
        for payment in stored.payments
    ]
    known = {event.id for event in stored.events}
    pushed = compute_order(
        stored.model_copy(
            update={
                "payments": [*new_payments, *added],
                "events": [*stored.events, *(e for e in events if e.id not in known)],
            }
        )
    )
    # `received_at` None: the server's own facts are never `clock_skew`.
    # TODO: #1336 with no clock, `undo_charge.unvouched_undos` is not asked here: pass the stored
    # receipts so a late no-PIN undo keeps its `permission_missing` when a server fact lands.
    # Since #2049 the same holds for a quick void: without `ctx.sends_received`,
    # `voids_received` and `events_received` it is never exempt here (the safe side, a flag).
    server_ctx = replace(
        ctx, server_made=True, proof_keys=UNCHECKED, received_at=None, sent_at=None
    )
    return merge_order(stored, pushed, server_ctx)


def qr_shift_for(shifts: Iterable[Shift], decided_at: dt.datetime) -> Shift | None:
    """The shift a QR payment decided at `decided_at` goes into: the latest opened of those
    open then; with none open, the latest opened one (a payment after its close, section 5.5
    rule 3). None when no shift was opened by then."""
    started = sorted(
        (shift for shift in shifts if shift.opened_at <= decided_at),
        key=lambda shift: (shift.opened_at, str(shift.id)),
    )
    open_then = [shift for shift in started if shift.close is None or shift.close.at > decided_at]
    chosen = open_then or started
    return chosen[-1] if chosen else None
