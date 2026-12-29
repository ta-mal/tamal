"""TM-2138 (proposed, recommended default, waiter loop r126): a dish of a take-out for later that
is still held from the kitchen ("Programado", #1649) is taken back like an unsent one.

No station has it yet, so its void, and the cancel of an order whose every sent dish was taken
back that way, need no manager's PIN (`pos.void`), as a dish taken back before Enviar needs none.
The tablet asks no PIN and no "¿Ya se preparó?" while it reads the order as held.

The server decides by its own receipts, never a tablet's clock (project rule, 2026-12-21). A void
of a sent line counts as held when the server stored it
- (`PushContext.voids_received`, the database's clock; a void this push brings: `receipts_at`,
  the stamp the database puts on it, else `received_at`)
- strictly before the order's fire time (`pickup.fire_at`: `pickup_due_at`, already on the
  server's clock, less the lead), and
- strictly before any "Mandar ya" (`kitchen_fired`), by when the server stored it
  (`events_received`; one in the same push counts as before the void) or by its own stamp when
  that stamp is at or before both the void's receipt and the void's own stamp: the tablet that
  taps it prints the kitchen's ticket at once, even offline, so a "Mandar ya" that reaches the
  server after the void can still hold that void for a manager, while one slow tablet that
  voids and then taps "Mandar ya" stays in order. A tablet's stamp only ever makes the release
  earlier.
Only a take-out is ever held (`pickup.held_from_kitchen`). A stored void or "Mandar ya" with no
receipt, or a void with no server clock to stamp it, is not held: the PIN rule stands. A void the
server stored after the release is kept, never refused, and held `permission_missing` like any
act without its permission; a manager's PIN (an `authorized_by` with `pos.void`) clears it.

Worked out again from the stored receipts on every push, so the verdict does not depend on who
pushes next, nor on the clock of that push: a void stored while held stays clean after the fire
time, and a "Mandar ya" stored after it, and tapped after it, does not undo it.

What is left: the fire time read is today's, and the server keeps no record that the order was
ever released.
TODO: #2162 keep the earliest release on the server and judge voids against it.
A pickup time set or moved later after the dishes reached the kitchen re-holds the order (for
Cocina too) unless the tablet also writes `kitchen_fired`. A tablet does when its own copy shows
the order in the kitchen, but one whose copy is stale (it has not pulled the send yet, or it
changes the channel to take-out), or a modified one, does not, and later voids then skip the
PIN. A pickup time moved earlier after a held void can hold that void for a manager (never the
other way).

`taken_back_while_held` is the corte's label for such a void (`VoidItem.kitchen_held`), read from
the documents' stamps alone: the corte reads no receipts.
"""

import datetime as dt
from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.pos import Order, OrderChannel, OrderEventKind, OrderLine
from tamal_pos_core.context import PushContext
from tamal_pos_core.pickup import fire_at


def _holds(order: Order) -> dt.datetime | None:
    """The order's fire time when it is a take-out that can be held at all; else None."""
    return fire_at(order) if _holds_at_all(order) else None


def held_voids(stored: Order | None, merged: Order, ctx: PushContext) -> frozenset[UUID]:
    """The sent lines of `merged` whose void the server stored while the take-out was held."""
    # TODO: #2162 judge against the earliest release the server kept, not today's fire time.
    fire = _holds(merged)
    if fire is None:
        return frozenset()
    stored_lines = {x.id: x for x in stored.lines} if stored is not None else {}
    stored_events = {e.id for e in stored.events} if stored is not None else set()
    now = ctx.receipts_at or ctx.received_at
    # Each "Mandar ya": when the server stored it, and the tablet's own stamp. The tablet that
    # taps it prints the kitchen's ticket at once, even offline, so its stamp may only make the
    # release earlier, never later (a clock set back is `clock_skew`'s to flag).
    fired = [
        (ctx.events_received.get(e.id) if e.id in stored_events else now, e.at)
        for e in merged.events
        if e.kind is OrderEventKind.kitchen_fired
    ]
    held: set[UUID] = set()
    for line in merged.lines:
        if line.void is None or line.sent_at is None:
            continue
        before = stored_lines.get(line.id)
        if before is not None and before.void == line.void:
            stamped = ctx.voids_received.get(line.id)
        else:
            stamped = now
        if stamped is None or stamped >= fire:
            continue
        # By its own stamp only when it is also at or before the void's own stamp: two tablets'
        # clocks, so one slow tablet that voids then taps "Mandar ya" stays in order.
        tapped = line.void.at
        if any(
            got is None or got <= stamped or (at <= stamped and at <= tapped) for got, at in fired
        ):
            continue
        held.add(line.id)
    return frozenset(held)


def hold_receipts_needed(orders: Iterable[Order], stored: Iterable[Order]) -> list[UUID]:
    """The orders whose receipts the server reads for a push (`orders`: what it brings; `stored`:
    what it holds of them): each take-out with a pickup time, pushed or stored. Sorted, each
    once."""
    return sorted({order.id for order in [*orders, *stored] if _holds_at_all(order)}, key=str)


def _holds_at_all(order: Order) -> bool:
    return order.channel is OrderChannel.takeout and order.pickup_at is not None


def held_cancels(order: Order, held: frozenset[UUID]) -> frozenset[UUID]:
    """The `cancelled` events of an order nothing of which reached a station: nobody paid (a
    reversed payment counts, as in `cancel_cycle.came_to_nothing`), it has a sent line, and each
    sent line's void is in `held`. A sent line not taken back, or taken back after the release,
    leaves the manager rule."""
    if order.payments:
        return frozenset()
    sent = {x.id for x in order.lines if x.sent_at is not None}
    if not sent or not sent <= held:
        return frozenset()
    return frozenset(e.id for e in order.events if e.kind is OrderEventKind.cancelled)


def taken_back_while_held(order: Order, line: OrderLine) -> bool:
    """The corte's label: a sent line voided with no manager and not prepared, by its stamp
    before the order's fire time and before any "Mandar ya" stamp. The documents' word only,
    never a permission: a manager's void, or a prepared dish, is never labelled, whatever a slow
    tablet's clock says."""
    fire = _holds(order)
    if fire is None or line.void is None or line.sent_at is None:
        return False
    if line.void.authorized_by is not None or line.void.was_prepared:
        return False
    at = line.void.at
    if at >= fire:
        return False
    return not any(e.kind is OrderEventKind.kitchen_fired and e.at <= at for e in order.events)
