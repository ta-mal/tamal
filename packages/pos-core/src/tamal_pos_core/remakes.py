"""#1597 (proposed, recommended default "rehacer-libre"): "Rehacer" on a sent dish.

A remake is an order event (`line_remade`) naming the sent line it makes again
(`data.line_id`), what changes (`note`) and an optional quick reason (`reason_code`). It is added
by id like any event, needs no manager's PIN and changes no amount: the bill stays as it was.

The server writes what the dish thrown away cost (`OrderEvent.waste_cost`) when it first stores
the event: the line's dish at its recipe cost on the order's business date, times the line's
quantity, rounded once. Like `unproven` the cost is the server's: what a device sends is
ignored, and an event the server holds keeps its own, so every order of arrival ends the same.
The corte counts the remakes of its sales (`remake_totals`), the same on the tablet
(`apps/app/src/local/corteRemakes.ts`). Pure: no clock, no database.
"""

import datetime as dt
import re
from collections.abc import Callable, Iterable
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.money import round_half_up
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderLine

_CANONICAL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)


def remade_line(order: Order, event: OrderEvent) -> OrderLine | None:
    """The line of `order` a `line_remade` event names, or None (another kind, or no such line).
    Only a UUID in its canonical form (any case) names a line: the tablet reads no other form
    (`corte_voids._id`), so both count the same remakes."""
    if event.kind is not OrderEventKind.line_remade:
        return None
    named = event.data.get("line_id")
    if not isinstance(named, str) or not _CANONICAL.fullmatch(named):
        return None
    wanted = UUID(named)
    return next((line for line in order.lines if line.id == wanted), None)


def _cost(
    order: Order, event: OrderEvent, cost_on: Callable[[UUID, dt.date], int | None]
) -> int | None:
    line = remade_line(order, event)
    # A line nobody sent has nothing to remake: no cost read (the corte does not count it).
    if line is None or line.sent_at is None:
        return None
    each = cost_on(line.menu_item_id, order.business_date)
    if each is None:
        return None
    return min(MAX_CENTS, max(0, round_half_up(each * line.qty)))


def with_waste_costs(
    stored: Order | None,
    merged: Order,
    cost_on: Callable[[UUID, dt.date], int | None] | None,
) -> Order:
    """Each event the server did not hold gets its cost from this push (None but on a remake of a
    line of the order whose dish has a recipe cost), whatever the device wrote; each event it held
    keeps its own."""
    held = {event.id for event in stored.events} if stored is not None else set()
    events = []
    for event in merged.events:
        if event.id in held:
            events.append(event)
            continue
        cost = None if cost_on is None else _cost(merged, event, cost_on)
        events.append(
            event if event.waste_cost == cost else event.model_copy(update={"waste_cost": cost})
        )
    return merged.model_copy(update={"events": events})


# TODO: #1603 the day summary shows the day's remakes (count, cost, without cost, by reason).
# The stock takes the same remakes as waste (`app.deplete_sales`, step 3, TM-1605): change both.
# TODO: #1682 leave out remakes that replaced a ticket nobody had started ("ya la empecé").
def remake_totals(orders: Iterable[Order]) -> tuple[int, int, int]:
    """The remakes of `orders` (each `line_remade` that names a sent line of its order still on
    it), what their dishes cost (capped), and how many have no cost. A dish taken off counts as
    its void only, even when a remake raced it from another tablet."""
    count = cost = without = 0
    for order in orders:
        for event in order.events:
            line = remade_line(order, event)
            if line is None or line.void is not None or line.sent_at is None:
                continue
            count += 1
            if event.waste_cost is None:
                without += 1
            else:
                cost = min(MAX_CENTS, cost + event.waste_cost)
    return count, cost, without
