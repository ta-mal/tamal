"""#612 (proposed, the recommended default): a table merge's voids are no waste.

A table merge voids the live lines of the order it empties and copies them onto the other order
(`merge_copies`). The dish moved; nothing was thrown away. Inventory reads a void's
`was_prepared` as waste (the depletion job, #182), so a merge's void marked prepared would take
the dish from stock twice: as waste on the emptied order and as a sale through the copy.

A merge's void is a void of a line of an order merged into another (`merged_into_order_id`),
dated exactly at one of the order's `merged_out` events: the tablet that merges writes the event
and the voids in one action, at one instant (contract section 5.3 rule 17). Since #626
(proposed) such a line counts as moved only when the order it was merged into has its
`merged_in` event at that instant and holds a copy of the line, sent if the line was, in the
push or as the server holds it; each copy moves one line of all the orders merged into it
(`moved_lines`). The server stores a moved line's void
with `was_prepared` false, whatever the device sent; it refuses nothing. Any other void keeps
what was sent: a merge's void with no copy (the dish is on no order: if the device says it was
prepared, it was thrown away), one dated before the event (a dish thrown away and then the table
merged is still waste), and one dated after it, which another tablet that did not know of the
merge wrote for a line the merge never copied. An order with no `merged_out` event has no
instant for its merge, so its voids keep what was sent too. A moved line's void also needs no
`pos.void` (`flags`, #626): the dish was not taken back, only moved to another table.
"""

import datetime as dt
from collections.abc import Collection, Mapping, Sequence
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine
from tamal_pos_core.merge_copies import copy_key


def _outs(order: Order) -> set[dt.datetime]:
    return {e.at for e in order.events if e.kind is OrderEventKind.merged_out}


def _is_copy(copy: OrderLine, line: OrderLine, since: dt.datetime) -> bool:
    """`copy` can be the copy of `line`: the same item, quantity, price, tax rate and options,
    created at or after `since`, not superseded, and sent when `line` was (rule 17: a copy keeps
    its source's `sent_at`, so voiding it later needs `pos.void` on its own order)."""
    return (
        copy_key(copy) == copy_key(line)
        and copy.created_at >= since
        and copy.superseded_by is None
        and (line.sent_at is None or copy.sent_at is not None)
    )


def moved_lines(
    order: Order, others: Mapping[UUID, Order], tolerance: dt.timedelta
) -> frozenset[UUID]:
    """The lines of `order` its table merge moved. `others`: the other orders of the location in
    sight, by id (`order` itself is read as given, not from there).

    A line moved when it is voided exactly at one of the order's `merged_out` events, the order
    it was merged into has a `merged_in` event at that instant, and that order holds a copy of it
    (`_is_copy`, created at or after the order's earliest `merged_out` event less `tolerance`).
    Each copy moves one line: the copies of an order are shared out among every order in sight
    merged into it, by order id and then line order, so one copy never moves two lines."""
    target = others.get(order.merged_into_order_id) if order.merged_into_order_id else None
    if target is None or target.id == order.id:
        return frozenset()
    sources = {o.id: o for o in others.values() if o.merged_into_order_id == target.id}
    sources[order.id] = order
    ins = {e.at for e in target.events if e.kind is OrderEventKind.merged_in}
    pool = sorted(target.lines, key=lambda x: (x.created_at, x.id))
    used: set[UUID] = set()
    moved: set[UUID] = set()
    for source_id in sorted(sources):
        source = sources[source_id]
        outs = _outs(source) & ins
        if source_id == target.id or not outs:
            continue
        since = min(_outs(source)) - tolerance
        for line in sorted(source.lines, key=lambda x: (x.created_at, x.id)):
            if line.void is None or line.void.at not in outs:
                continue
            copy = next((c for c in pool if c.id not in used and _is_copy(c, line, since)), None)
            if copy is not None:
                used.add(copy.id)
                if source_id == order.id:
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
