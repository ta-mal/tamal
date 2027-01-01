"""TM-2089 (proposed, recommended default, waiter loop r111): who may take a table's allergy off.

"Quitar" on a chip of the table's allergy adds a `table_allergy_cleared` event (the marks are
never rewritten; `table_allergy` reads what still shows). Before any dish of the order went to the
kitchen the waiter's own clear is enough: nobody cooked from it. Once a dish was sent, the kitchen
may already be cooking around the allergy, so the clear needs a manager's PIN: its
`authorized_by` (proven like any event's) must hold `pos.void`, a manager clearing herself
included, so every clear after a send is a correction the kitchen is told about (`is_correction`).

The server checks it as the clear first arrives: the order it already held was sent, or the push
brings a send dated at or before the clear (an offline tablet that took a wrong chip off and then
tapped Enviar pushes both at once; its own clock orders its own acts). Trusting that order grants
nothing a waiter cannot do anyway, since before a send any waiter may take a mark off; a send the
server already held is never the tablet's word. A tie keeps the allergy. One that fails is stored
like everything else, never refused, and marked `unproven` (the server's mark, set once, kept), so
it takes nothing off on any screen until a manager's counted `event_vouched` names it; while it
stands unvouched the order is `permission_missing`. Pure: no clock, no database.

Set once, like every server mark: a clear the server took before it learned of a send (another
tablet's, pushed later) stays a clear before the send. The tablet that made it had sent nothing.
"""
# TODO: #2118 when a send arrives after a counted no-PIN clear, tell the kitchen a correction too
# (the sending tablet's paper printed the allergy; Cocina's screen drops it silently).

from collections.abc import Collection, Mapping
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind


def sent_to_the_kitchen(order: Order) -> bool:
    """Some dish of the order reached a station (its `sent_at`), or a `sent` event says so."""
    return any(line.sent_at is not None for line in order.lines) or any(
        event.kind is OrderEventKind.sent for event in order.events
    )


def unbacked_allergy_clears(
    stored: Order | None, merged: Order, staff: Mapping[UUID, Collection[Permission]] | None
) -> frozenset[UUID]:
    """The new `table_allergy_cleared` events without an `authorized_by` holding `pos.void` in
    `staff` (the server's list as they arrive) that arrive on an order the server already held
    sent, or with a send in the push dated at or before them. None when the staff is not known,
    as every permission check."""
    if staff is None or not sent_to_the_kitchen(merged):
        return frozenset()
    held = {event.id for event in stored.events} if stored is not None else set()
    held_sent = stored is not None and sent_to_the_kitchen(stored)
    was_sent = {line.id for line in stored.lines if line.sent_at} if stored is not None else set()
    # When each send this push brings happened, by the tablet's word (see the module's note).
    sends = [line.sent_at for line in merged.lines if line.sent_at and line.id not in was_sent]
    sends += [e.at for e in merged.events if e.kind is OrderEventKind.sent and e.id not in held]

    def manager(who: UUID | None) -> bool:
        return who is not None and Permission.pos_void in staff.get(who, ())

    # TODO: #2114 the manager's proof signs the clear's kind, order, id and cycle, not its
    # `event_ids`, `allergens` or note; a modified tablet could widen what a PIN takes off.
    return frozenset(
        event.id
        for event in merged.events
        if event.kind is OrderEventKind.table_allergy_cleared
        and event.id not in held
        and not manager(event.authorized_by)
        and (held_sent or any(at <= event.at for at in sends))
    )


def is_correction(event: OrderEvent) -> bool:
    """A clear the kitchen is told about ("CORRECCIÓN"): a manager stood behind it, by PIN
    (`authorized_by`) or by a vouch of one the server marked. A waiter's own clear before Enviar
    is neither: no dish had gone out with the allergy."""
    return event.authorized_by is not None or event.unproven


def waiting_allergy_clears(order: Order, vouched: frozenset[UUID]) -> bool:
    """The order holds a clear the server marked that no manager vouched for yet:
    `permission_missing` while it does."""
    return any(
        event.kind is OrderEventKind.table_allergy_cleared
        and event.unproven
        and event.id not in vouched
        for event in order.events
    )
