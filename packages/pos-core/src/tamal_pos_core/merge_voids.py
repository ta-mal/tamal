"""#612 (proposed, the recommended default): a table merge's voids are no waste.

A table merge voids the live lines of the order it empties and copies them onto the other order
(`merge_copies`). The dish moved; nothing was thrown away. Inventory reads a void's
`was_prepared` as waste (the depletion job, #182), so a merge's void marked prepared would take
the dish from stock twice: as waste on the emptied order and as a sale through the copy.

A merge's void is a void of a line of an order merged into another (`merged_into_order_id`),
dated exactly at one of the order's `merged_out` events: the tablet that merges writes the event
and the voids in one action, at one instant (contract section 5.3 rule 17). Since #626
(proposed) such a line counts as moved only when the order it was merged into holds a copy of
it, in the push or as the server holds it (`moved_lines`). The server stores a moved line's void
with `was_prepared` false, whatever the device sent; it refuses nothing. Any other void keeps
what was sent: a merge's void with no copy (the dish is on no order: if the device says it was
prepared, it was thrown away), one dated before the event (a dish thrown away and then the table
merged is still waste), and one dated after it, which another tablet that did not know of the
merge wrote for a line the merge never copied. An order with no `merged_out` event has no
instant for its merge, so its voids keep what was sent too. A moved line's void also needs no
`pos.void` (`flags`, #626): the dish was not taken back, only moved to another table.
"""

import datetime as dt
from collections import Counter
from collections.abc import Collection, Iterable, Sequence
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine
from tamal_pos_core.merge_copies import copy_key


def moved_lines(
    order: Order, target_lines: Iterable[OrderLine], tolerance: dt.timedelta
) -> frozenset[UUID]:
    """The lines of `order` its table merge moved: voided exactly at one of its `merged_out`
    events, with a copy among `target_lines`, the lines of the order it was merged into: a line
    of the same item, quantity, price, tax rate and options (`merge_copies.copy_key`), created at
    or after its earliest `merged_out` event less `tolerance`. One copy moves one line, in the
    order's line order."""
    outs = {e.at for e in order.events if e.kind is OrderEventKind.merged_out}
    if order.merged_into_order_id in (None, order.id) or not outs:
        return frozenset()
    since = min(outs) - tolerance
    copies = Counter(copy_key(x) for x in target_lines if x.created_at >= since)
    moved: set[UUID] = set()
    for line in order.lines:
        key = copy_key(line)
        if line.void is not None and line.void.at in outs and copies[key] > 0:
            copies[key] -= 1
            moved.add(line.id)
    return frozenset(moved)


def moved_not_wasted(lines: Sequence[OrderLine], moved: Collection[UUID]) -> list[OrderLine]:
    """`lines` with the void of every moved line set to `was_prepared` false."""
    # A prepared void the server held before the merge arrived turns not prepared here, but
    # `held_voids` puts it back when the server checks PIN proofs (#620): only a proven pushed
    # void changes a held one.
    # TODO: #615 a proven earlier void that is not prepared still replaces a held prepared one,
    # and a waste entry the depletion job already wrote for it stays.
    kept: list[OrderLine] = []
    for line in lines:
        void = line.void
        if void is not None and void.was_prepared and line.id in moved:
            line = line.model_copy(update={"void": void.model_copy(update={"was_prepared": False})})
        kept.append(line)
    return kept
