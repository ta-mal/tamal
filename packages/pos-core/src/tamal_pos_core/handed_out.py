"""#1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"): a take-out paid
before pickup stays on Mesas ("Para llevar") until a person taps "Entregar".

"Entregar" is a `picked_up` event (`data` `{}`, `pos.sell`, no PIN), added by id to the closed
order, which is never reopened for it. It is set once: the order is handed over from the earliest
one, and nothing takes it back, so two devices that both tap it, and a cook's "Listo" that
arrives before or after it, end the same in any order of arrival. A `picked_up` the server marked
`unproven` or flagged still counts, like "Mandar ya": it only moves a card on the floor.

"+ Agregar" on such a take-out opens a new bill of its own (paid on its own, the paid one is never
touched); its `opened` event carries `data.add_on_of`, the id of the bill it goes out with.

The tablet's copy (`apps/app/src/local/handedOut.ts`) is held to these rules by
`tests/vectors/handed_out.json`.
"""

import datetime as dt
import re
from uuid import UUID

from tamal_contracts.pos import Order, OrderChannel, OrderEventKind, OrderStatus
from tamal_pos_core.dish_refund import standing_refunds
from tamal_pos_core.walkout import standing_walkout

_CANONICAL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def handed_out_at(order: Order) -> dt.datetime | None:
    """When the bag went to the guest: the earliest `picked_up` event. None: not yet."""
    taps = [event.at for event in order.events if event.kind is OrderEventKind.picked_up]
    return min(taps, default=None)


def given_back_in_full(order: Order) -> bool:
    """Its dish refunds gave back the whole bill (or more): "Total actual" is $0.00, as the
    tablet's closed account says "Cuenta devuelta por completo"."""
    refunds = standing_refunds(order)
    return bool(refunds) and order.totals.total - sum(r.data.amount for r in refunds) <= 0


def awaiting_pickup(order: Order) -> bool:
    """A take-out paid in full (closed) that nobody handed over yet: it waits on Mesas. An open
    one keeps today's place ("Sin mesa"); a table's order and a quick sale never wait, nor does a
    take-out given back in full (#1851's "Devolver toda la cuenta"): there is nothing to hand
    over, so it goes to "Cuentas cerradas"; one dish given back leaves the rest waiting. Nor does
    a take-out the guest walked out on (#1994's "Se fue sin pagar", while it stands): the guest
    is gone, so there is no bag to hand over. (The vectors carry no money; both exceptions are
    held alike by each side's own tests.)"""
    return (
        order.channel is OrderChannel.takeout
        and order.status is OrderStatus.closed
        and handed_out_at(order) is None
        and not given_back_in_full(order)
        and standing_walkout(order) is None
    )


def add_on_of(order: Order) -> UUID | None:
    """The bill a "+ Agregar" bill goes out with: `data.add_on_of` of the earliest `opened`
    event (by its instant, then its id), only an id in canonical form that is not the order's
    own. None: an ordinary order."""
    opened = sorted(
        (event for event in order.events if event.kind is OrderEventKind.opened),
        key=lambda event: (event.at, event.id),
    )
    if not opened:
        return None
    named = opened[0].data.get("add_on_of")
    if not isinstance(named, str) or _CANONICAL.fullmatch(named) is None:
        return None
    found = UUID(named)
    return None if found == order.id else found
