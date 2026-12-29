"""TM-2089 (proposed, recommended default, waiter loop r111): who may take a table's allergy off.

"Quitar" on a chip of the table's allergy adds a `table_allergy_cleared` event (the marks are
never rewritten; `table_allergy` reads what still shows). Before any dish of the order went to the
kitchen the waiter's own clear is enough: nobody cooked from it. Once a dish was sent, the kitchen
may already be cooking around the allergy, so the clear needs a manager: its `by` or its
`authorized_by` (a manager's PIN, proven like any event's) must hold `pos.void`.

The server checks it as the clear first arrives, against the order as it stands with the push
(stored or pushed: a send in the same push counts, since the server cannot tell which came first,
and the safe side is to keep the allergy). One that fails is stored like everything else, never
refused, and marked `unproven` (the server's mark, set once, kept), so it takes nothing off on any
screen until a manager's counted `event_vouched` names it; while it stands unvouched the order is
`permission_missing`. Pure: no clock, no database.
"""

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
    """The new `table_allergy_cleared` events that arrive on an order already sent to the kitchen
    (`merged`, the push included) with neither their `by` nor their `authorized_by` holding
    `pos.void` in `staff` (the server's list as they arrive). None when the staff is not known,
    as every permission check."""
    if staff is None or not sent_to_the_kitchen(merged):
        return frozenset()
    held = {event.id for event in stored.events} if stored is not None else set()

    def manager(who: UUID | None) -> bool:
        return who is not None and Permission.pos_void in staff.get(who, ())

    return frozenset(
        event.id
        for event in merged.events
        if event.kind is OrderEventKind.table_allergy_cleared
        and event.id not in held
        and not manager(event.by)
        and not manager(event.authorized_by)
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
