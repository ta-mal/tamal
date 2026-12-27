"""#1649 (proposed, recommended default "para-cuando", waiter loop r18): a take-out for later.

A cashier sets when the guest comes ("¿Para cuándo?": `Order.pickup_at`, a fact with its own clock,
`changed_at.pickup`). Its sent dishes are held from the kitchen until `KITCHEN_LEAD_MINUTES` before
that time, on the server's clock, or until a person taps "Mandar ya" (a `kitchen_fired` event).

The server never trusts the tablet's clock alone for that window (project rule, 2026-12-21): when
it first holds a change of `pickup_at` it puts it on its own clock (`pickup_due_at`), moved by how
far the pushing device's clock was from its own at that push (`PushRequest.sent_at` against the
receive time). A tablet running ten minutes fast, or one that was offline for an hour, gets the
same fire time as one on time; an order already past it fires as it arrives.

Order of arrival: `pickup_due_at` follows the standing `pickup_at` change (the later clock wins,
fact by fact), and is worked out by the push that brought that change: a later push that carries
the same change keeps it. Two devices that change the time end the same in any order of arrival.

`held_from_kitchen` and `fire_at` are the rules every Cocina screen reads; the tablet's copy
(`apps/app/src/local/pickup.ts`) is held to them by `tests/vectors/pickup.json`.
"""

import datetime as dt

from tamal_contracts.pos import KITCHEN_LEAD_MINUTES, Order, OrderChannel, OrderEventKind
from tamal_contracts.sync import EARLIEST_INSTANT, LAST_INSTANT
from tamal_pos_core.context import PushContext

KITCHEN_LEAD = dt.timedelta(minutes=KITCHEN_LEAD_MINUTES)


def _in_calendar(instant: dt.datetime) -> dt.datetime:
    return min(max(instant, EARLIEST_INSTANT), LAST_INSTANT)


def on_server_clock(
    pickup_at: dt.datetime, *, sent_at: dt.datetime | None, received_at: dt.datetime
) -> dt.datetime:
    """`pickup_at`, written on the clock of a device that pushed at its `sent_at`, put on the
    server's clock (it received the push at `received_at`). No `sent_at` (a merge outside a
    push): the device's clock is taken as the server's.

    Security review r1: `PushRequest.sent_at` has no bounds, so it is first held inside the
    calendar (`tamal_pos_core.calendar`), and so is the answer: a hostile or reset clock moves
    only its own order's fire time and never breaks the push (the push is flagged `clock_skew`
    by its clocks anyway)."""
    if sent_at is None:
        return _in_calendar(pickup_at)
    offset = received_at - _in_calendar(sent_at)
    return _in_calendar(_in_calendar(pickup_at) + offset)


def with_pickup_due(stored: Order | None, merged: Order, ctx: PushContext) -> Order:
    """`merged` with the server's `pickup_due_at`; what the device sent there is never read.

    - No `pickup_at`: none.
    - The same `pickup_at` change the server already held (same instant, same clock): the one it
      worked out then, so a device that pulled the change and pushes it again moves nothing.
    - A new change, in a push (`ctx.received_at`): worked out from this push's clocks.
    - A new change with no server clock (the server's own facts never bring one): none yet."""
    due: dt.datetime | None = None
    if merged.pickup_at is not None:
        same = (
            stored is not None
            and stored.pickup_at == merged.pickup_at
            and stored.changed_at.pickup == merged.changed_at.pickup
        )
        if same and stored is not None and stored.pickup_due_at is not None:
            due = stored.pickup_due_at
        elif ctx.received_at is not None:
            due = on_server_clock(
                merged.pickup_at, sent_at=ctx.sent_at, received_at=ctx.received_at
            )
    if merged.pickup_due_at == due:
        return merged
    return merged.model_copy(update={"pickup_due_at": due})


def fire_at(order: Order) -> dt.datetime | None:
    """When the held dishes reach the kitchen, on the server's clock. None: nothing to wait for
    (no pickup time) or the server has not answered for this pickup time yet."""
    if order.pickup_at is None or order.pickup_due_at is None:
        return None
    return order.pickup_due_at - KITCHEN_LEAD


def fired_early(order: Order) -> bool:
    """A person tapped "Mandar ya": the order goes to the kitchen now, and nothing holds it
    again."""
    return any(event.kind is OrderEventKind.kitchen_fired for event in order.events)


def held_from_kitchen(order: Order, server_now: dt.datetime) -> bool:
    """The order's sent dishes are not on any Cocina screen yet ("Programados" lists them).

    Held while it is a take-out with a pickup time, nobody tapped "Mandar ya" and the server's
    clock is before `fire_at`, or the server has not answered for this pickup time (an offline
    tablet keeps the order and shows its time; the kitchen gets it on the server's clock once it
    syncs). Only a take-out (security review r1): a pickup time on any other order holds
    nothing, so it can never hide a table's tickets from the kitchen."""
    if order.channel is not OrderChannel.takeout:
        return False
    if order.pickup_at is None or fired_early(order):
        return False
    fire = fire_at(order)
    return fire is None or server_now < fire
