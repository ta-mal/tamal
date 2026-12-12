"""#612 (proposed, the recommended default): a table merge's voids are no waste.

A table merge voids the live lines of the order it empties and copies them onto the other order
(`merge_copies`). The dish moved; nothing was thrown away. Inventory reads a void's
`was_prepared` as waste (the depletion job, #182), so a merge's void marked prepared would take
the dish from stock twice: as waste on the emptied order and as a sale through the copy.

A merge's void is a void of a line of an order merged into another (`merged_into_order_id`),
dated at or after the order's earliest `merged_out` event: the tablet that merges writes the
event and the voids together, on one clock, and once merged the order is empty. The server
stores such a void with `was_prepared` false, whatever the device sent; it refuses nothing. A
void dated before the event is the waiter's own and keeps what was sent: a dish thrown away and
then the table merged is still waste. An order with no `merged_out` event has no instant for its
merge, so its voids keep what was sent too.

It reads only the joined order (the earliest void of each line, the merge, the events: each a
set-once or by-id fact), so the result does not depend on which device or push came first.
"""

from collections.abc import Sequence
from uuid import UUID

from tamal_contracts.pos import OrderEvent, OrderEventKind, OrderLine


def moved_not_wasted(
    lines: Sequence[OrderLine], merged_into: UUID | None, events: Sequence[OrderEvent]
) -> list[OrderLine]:
    """`lines` with every void the order's merge made set to `was_prepared` false."""
    outs = [e.at for e in events if e.kind is OrderEventKind.merged_out]
    if merged_into is None or not outs:
        return list(lines)
    merged_at = min(outs)
    # TODO: #615 a prepared void the server held before the merge arrived turns not prepared
    # here, but a waste entry the depletion job already wrote for it stays.
    kept: list[OrderLine] = []
    for line in lines:
        void = line.void
        if void is not None and void.was_prepared and void.at >= merged_at:
            line = line.model_copy(update={"void": void.model_copy(update={"was_prepared": False})})
        kept.append(line)
    return kept
