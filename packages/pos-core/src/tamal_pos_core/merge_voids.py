"""#612 (proposed, the recommended default): a table merge's voids are no waste.

A table merge voids the live lines of the order it empties and copies them onto the other order
(`merge_copies`). The dish moved; nothing was thrown away. Inventory reads a void's
`was_prepared` as waste (the depletion job, #182), so a merge's void marked prepared would take
the dish from stock twice: as waste on the emptied order and as a sale through the copy.

A merge's void is a void of a line of an order merged into another (`merged_into_order_id`),
dated exactly at one of the order's `merged_out` events: the tablet that merges writes the event
and the voids in one action, at one instant (contract section 5.3 rule 17). The server stores
such a void with `was_prepared` false, whatever the device sent; it refuses nothing. Any other
void keeps what was sent: one dated before the event (a dish thrown away and then the table
merged is still waste), and one dated after it, which another tablet that did not know of the
merge wrote for a line the merge never copied. An order with no `merged_out` event has no
instant for its merge, so its voids keep what was sent too.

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
    outs = {e.at for e in events if e.kind is OrderEventKind.merged_out}
    if merged_into is None or not outs:
        return list(lines)
    # TODO: #615 a prepared void the server held before the merge arrived turns not prepared
    # here, but a waste entry the depletion job already wrote for it stays.
    # TODO: #620 a device can rewrite a stored void (an earlier one, or a merge at its instant)
    # with no new PIN proof, and nothing records it.
    kept: list[OrderLine] = []
    for line in lines:
        void = line.void
        if void is not None and void.was_prepared and void.at in outs:
            line = line.model_copy(update={"void": void.model_copy(update={"was_prepared": False})})
        kept.append(line)
    return kept
