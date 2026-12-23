"""#1444 (proposed, recommended default): a join carries a person's void to the copy of the same
dish on the bill that stays.

Two tablets can fold one bill C into two bills of a table, one each (C into B while away, C into
A by a tap): each of A and B then holds a copy of C's dish, with the id made from the dish's
version and the bill (`copy_of.stable_id`). When a manager takes the copy on B off and B then
joins A, the join writes that void on A's copy too, at the join's instant, by the person joining,
with nobody's PIN (`foldCopies.ts` `carriedVoid`). On a sent copy that is a `pos.void` act the
joiner may not hold; the server leaves it out of the check, and only it, when everything below
holds (any other void keeps the rule):

- the void names nobody's authorization, is by the person of a `merged_in` event of this order
  from a bill S, and is dated exactly at that event;
- S, as this push leaves it, is merged into this order (`merged_into_order_id`) with a
  `merged_out` event into it at that instant: S is in this push (a join writes both bills);
- S holds a line L voided before that instant whose void would itself be allowed on this sent
  copy (`flags.may_void`: its `by` or its `authorized_by` holds `pos.void`; a waiter's take-off of
  a dish that was unsent on S but is sent here stays for a manager);
- the copy is L's version on this order: its id is `stable_id("line", version, order)`, the
  version being what S's `copy_of` says L carries, else L itself. The id is the proof: no other
  line can have it, and it does not depend on which `merged_in` events the server got first.

A void the server already accepted stays accepted: one the held document carries unchanged on a
line it held sent, at the instant of a held `merged_in` event, by nobody's authorization, when the
held order was not flagged `permission_missing` (a later push of the bill alone, S out of sight).
"""

import datetime as dt
from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, SyncFlag
from tamal_pos_core.copy_of import copies_in, stable_id
from tamal_pos_core.flags import Staff, may_void
from tamal_pos_core.merge_voids import MergeSight


def _version(source: Order, line: OrderLine) -> UUID:
    carried = copies_in(source.events).get(line.id)
    return carried.line if carried is not None else line.id


def _joins(order: Order, sight: MergeSight) -> Iterable[tuple[Order, dt.datetime, UUID]]:
    """Each bill S this push merges into `order`, with the instant and the person of the join."""
    for event in order.events:
        if event.kind is not OrderEventKind.merged_in:
            continue
        source_id = event.data.get("from_order_id")
        source = next((o for o in sight.orders.values() if str(o.id) == source_id), None)
        if source is None or source.merged_into_order_id != order.id:
            continue
        outs = {
            e.at
            for e in source.events
            if e.kind is OrderEventKind.merged_out and e.data.get("into_order_id") == str(order.id)
        }
        if event.at in outs:
            yield source, event.at, event.by


# TODO: #1447 a sent copy reaching the server after the join that carried a void onto it (the
# other bill out of that push), and a take-off of a dish unsent there, are still held.
def _carried_now(order: Order, sight: MergeSight, staff: Staff | None) -> set[UUID]:
    lines = {x.id: x for x in order.lines if x.void is not None and x.sent_at is not None}
    found: set[UUID] = set()
    for source, at, by in _joins(order, sight):
        for line in source.lines:
            if line.void is None or line.void.at >= at:
                continue
            copy = lines.get(stable_id("line", _version(source, line), order.id))
            if (
                copy is not None
                and copy.void is not None
                and copy.void.at == at
                and copy.void.by == by
                and copy.void.authorized_by is None
                and may_void(staff, copy, line.void)
            ):
                found.add(copy.id)
    return found


def _accepted_before(order: Order, held: Order | None) -> set[UUID]:
    if held is None or SyncFlag.permission_missing in held.flags:
        return set()
    joins = {(e.at, e.by) for e in held.events if e.kind is OrderEventKind.merged_in}
    kept = {x.id: x for x in held.lines if x.void is not None and x.sent_at is not None}
    return {
        x.id
        for x in order.lines
        if x.void is not None
        and x.void.authorized_by is None
        and (x.void.at, x.void.by) in joins
        and (was := kept.get(x.id)) is not None
        and was.void == x.void
        and was.sent_at == x.sent_at
    }


def carried_voids(
    order: Order, sight: MergeSight | None, held: Order | None, staff: Staff | None
) -> frozenset[UUID]:
    """The lines of `order` (as merged now) whose void is a person's void a join carried, which
    `pos.void` leaves out (see the module). `held`: what the server held before this push."""
    now = _carried_now(order, sight, staff) if sight is not None else set()
    return frozenset(now | _accepted_before(order, held))
