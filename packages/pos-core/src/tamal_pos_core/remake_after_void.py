"""TM-2195 (proposed, recommended default, waiter loop r140): a "Rehacer" made after its dish was
voided on another tablet.

A remake (`line_remade`, #1597) names a sent line of its order (`remakes.remade_line`). When that
line's void is stamped at or before the remake (to the millisecond, as the tablet compares), the
tablet that remade it had not seen the void (a tablet that has seen it no longer offers Rehacer on
the dish): an offline tablet, or a slow link. The void stands and the remake is stored as made,
never dropped: the bill stays as the void left it and the corte counts the void only
(`remakes.remake_totals` skips a remake of a voided line). The order is flagged
`remake_after_void` (holds nothing). Cocina shows that REHACER cancelled ("Rehacer cancelado ·
platillo anulado") and the tablet that made it tells its waiter, who may order the dish again as a
new line. A void stamped after the remake is a manager voiding a remade dish: no such case, and
nor is a partial void (#1302), which leaves the rest of the dish standing on a line of its own.

Both facts are set once (a void and an event are never rewritten), so the answer depends only on
which facts exist: any number of devices end the same in any order of arrival. The tablet's twin
is `apps/app/src/local/remakeAfterVoid.ts`, held to this by `vectors/remake_after_void.json`.
"""

from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import Order, OrderEvent
from tamal_pos_core.remakes import remade_line
from tamal_pos_core.voided_qty import remainder_of


def remakes_after_void(order: Order) -> list[OrderEvent]:
    """The remakes of `order` made at or after the void of the sent line they name."""
    found: list[OrderEvent] = []
    for event in order.events:
        line = remade_line(order, event)
        if line is None or line.sent_at is None or line.void is None:
            continue
        # A partial void (#1302) leaves the rest of the dish standing on a line of its own.
        # TODO: #2199 a Rehacer of a dish a partial void took part of.
        if remainder_of(order.lines, line) is not None:
            continue
        if instant_ms(event.at) >= instant_ms(line.void.at):
            found.append(event)
    return found


def remade_after_void(order: Order) -> bool:
    """`order` has a remake made after its dish was voided (`SyncFlag.remake_after_void`)."""
    return bool(remakes_after_void(order))
