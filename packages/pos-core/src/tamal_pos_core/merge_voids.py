"""#612 (proposed, the recommended default): a table merge's voids are no waste.

A table merge voids the live lines of the order it empties and copies them onto the other order
(`merge_copies`). The dish moved; nothing was thrown away. Inventory reads a void's
`was_prepared` as waste (the depletion job, #182), so a merge's void marked prepared would take
the dish from stock twice: as waste on the emptied order and as a sale through the copy.

A merge's void is a void of a line of an order merged into another (`merged_into_order_id`),
dated exactly at one of the order's `merged_out` events: the tablet that merges writes the event,
the voids and the copies in one action, at one instant, and pushes both orders in one push
(contract section 5.3 rule 17). Since #626 (proposed) such a line counts as moved only when that
push also brings the copy (`moved_lines`). The server stores a moved line's void with
`was_prepared` false, whatever the device sent; it refuses nothing. Any other void keeps what was
sent: a merge's void with no copy in its push (the dish is on no order: if the device says it was
prepared, it was thrown away), one dated before the event (a dish thrown away and then the table
merged is still waste), and one dated after it, which another tablet that did not know of the
merge wrote for a line the merge never copied. An order with no `merged_out` event has no instant
for its merge, so its voids keep what was sent too. A merge's void of a sent line still needs
`pos.void` like any void (#626, proposed): the server cannot tie a copy to its void across
pushes, so a waiter's merge is held `permission_missing` for a manager to look at.

#655: a copy the same push voids moves nothing (`_is_copy`), and an order the database refuses
only when the server writes it shows no copies: `mermia_api.pos.push_apply` undoes the push's
writes and merges it again with that order in `StoredDocuments.refused_orders`.
"""

import datetime as dt
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, field
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine
from tamal_pos_core.merge_copies import copy_key


@dataclass(frozen=True, slots=True)
class MergeSight:
    """#626: where a table merge's copies are looked for: what one push brings."""

    orders: Mapping[UUID, Order] = field(default_factory=dict)
    """The orders of the push the server keeps, as it will hold them after the push, by id."""
    held: Mapping[UUID, Order] = field(default_factory=dict)
    """What the server held for those ids before the push: its lines are no new copies, and
    its voids were no part of this push's merge."""
    sources: Mapping[UUID, Order] = field(default_factory=dict)
    """#1444 review: the bills the server held that the `merged_in` events of `held` name, as
    it held them before the push (`copy_of.fold_copy`)."""


def _is_copy(copy: OrderLine, line: OrderLine, tolerance: dt.timedelta) -> bool:
    """`copy` can be the copy the merge made of `line`: the same item, quantity, price, tax rate
    and options, created within `tolerance` of the merge's instant (`line.void.at`), not
    superseded, live (#655: a copy the push also voids is on no order, so the dish would leave
    both), and sent when `line` was (rule 17: a copy keeps its source's `sent_at`, so voiding it
    later needs `pos.void` on its own order)."""
    assert line.void is not None
    return (
        copy_key(copy) == copy_key(line)
        and abs(copy.created_at - line.void.at) <= tolerance
        and copy.superseded_by is None
        and copy.void is None
        and (line.sent_at is None or copy.sent_at is not None)
    )


def moved_lines(order: Order, sight: MergeSight, tolerance: dt.timedelta) -> frozenset[UUID]:
    """The lines of `order` (as merged now, not read from `sight`) its table merge moved.

    A line moved when this push voids it exactly at one of the order's `merged_out` events, the
    order it was merged into is in the push with a `merged_in` event at that instant, and this
    push brings a copy of it there (`_is_copy`; a line the server already held is no copy). Each
    copy moves one line: the copies are shared out among every order of the push merged into
    that one, by order id and then line order."""
    target = sight.orders.get(order.merged_into_order_id) if order.merged_into_order_id else None
    if target is None or target.id == order.id:
        return frozenset()
    sources = {o.id: o for o in sight.orders.values() if o.merged_into_order_id == target.id}
    sources[order.id] = order
    ins = {e.at for e in target.events if e.kind is OrderEventKind.merged_in}
    old = sight.held.get(target.id)
    had = {x.id for x in old.lines} if old is not None else set()
    pool = sorted((x for x in target.lines if x.id not in had), key=lambda x: (x.created_at, x.id))
    used: set[UUID] = set()
    moved: set[UUID] = set()
    for source_id in sorted(sources):
        source = sources[source_id]
        outs = {e.at for e in source.events if e.kind is OrderEventKind.merged_out} & ins
        before = sight.held.get(source_id)
        voided_before = {x.id for x in before.lines if x.void} if before is not None else set()
        if source_id == target.id or not outs:
            continue
        for line in sorted(source.lines, key=lambda x: (x.created_at, x.id)):
            if line.void is None or line.void.at not in outs or line.id in voided_before:
                continue
            copy = next(
                (c for c in pool if c.id not in used and _is_copy(c, line, tolerance)), None
            )
            if copy is not None:
                used.add(copy.id)
                if source_id == order.id:
                    moved.add(line.id)
    return frozenset(moved)


def moved_not_wasted(lines: Sequence[OrderLine], moved: Collection[UUID]) -> list[OrderLine]:
    """`lines` with the void of every moved line set to `was_prepared` false."""
    # TODO: #615 a proven earlier void that is not prepared still replaces a held prepared one,
    # and a waste entry the depletion job already wrote for it stays.
    kept: list[OrderLine] = []
    for line in lines:
        void = line.void
        if void is not None and void.was_prepared and line.id in moved:
            line = line.model_copy(update={"void": void.model_copy(update={"was_prepared": False})})
        kept.append(line)
    return kept
