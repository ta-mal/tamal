"""#1271 (proposed, recommended default): an automatic join of two bills of one table needs no
manager's PIN, though dishes were already sent.

A join voids the sent dishes of the bill it ends and copies them onto the other bill, then
cancels the first. Each of those is a `pos.void` act, so a waiter's join is held
`permission_missing`. When two tablets opened one free table at once, nobody threw anything
away: the dishes moved between two bills of one party. The server therefore leaves those acts
out of the `pos.void` check, and only those, when everything below holds (the narrowest
exception; any other case keeps the old rule):

- the bill is merged into another one of the same table (both have a `table_id`);
- both were opened at most `WINDOW` apart (`opened_at` is set once, so no tablet can move it);
- neither has any payment (a reversed one too), discount (the order's or a dish's) or split;
- the bill's `merged_out` event and the other bill's `merged_in` event of one instant are both
  marked `data.automatic: true` by the tablet;
- the void is of a dish voided at that instant for which the other bill holds a copy
  (`_is_copy`, one copy for one dish), and the cancel is the one the join made
  (`data.reason` is `merged` and `data.into_order_id` the other bill), with no sent dish left
  live on the bill.

The other bill is read as this push leaves it, else as the server holds it, so a bill pushed
again alone is judged the same way. The marks are the tablet's word, like every fact; what the
server checks is what they exempt: dishes that stand on the other bill.
"""

import datetime as dt
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind
from tamal_pos_core.merge_voids import MergeSight, _is_copy

WINDOW = dt.timedelta(minutes=5)


@dataclass(frozen=True, slots=True)
class AutoJoin:
    """What an automatic join exempts from `pos.void`: the voids of these lines and these
    `cancelled` events."""

    lines: frozenset[UUID] = frozenset()
    events: frozenset[UUID] = frozenset()


NO_AUTO_JOIN = AutoJoin()


def _plain(order: Order) -> bool:
    return (
        not order.payments
        and order.discount is None
        and all(line.discount is None for line in order.lines)
        and order.split_mode.value == "none"
    )


def _automatic_instants(order: Order, kind: OrderEventKind) -> set[dt.datetime]:
    return {e.at for e in order.events if e.kind is kind and e.data.get("automatic") is True}


def auto_join_of(order: Order, sight: MergeSight, tolerance: dt.timedelta) -> AutoJoin:
    """The acts of `order` (as merged now) an automatic join exempts; empty when it is none."""
    into = order.merged_into_order_id
    target = None if into is None else sight.orders.get(into) or sight.stored.get(into)
    if target is None or target.id == order.id:
        return NO_AUTO_JOIN
    if order.table_id is None or order.table_id != target.table_id:
        return NO_AUTO_JOIN
    if abs(order.opened_at - target.opened_at) > WINDOW or not (_plain(order) and _plain(target)):
        return NO_AUTO_JOIN
    instants = _automatic_instants(order, OrderEventKind.merged_out) & _automatic_instants(
        target, OrderEventKind.merged_in
    )
    if not instants:
        return NO_AUTO_JOIN
    used: set[UUID] = set()
    moved: set[UUID] = set()
    for line in sorted(order.lines, key=lambda x: (x.created_at, x.id)):
        if line.void is None or line.void.at not in instants:
            continue
        copy = next(
            (c for c in target.lines if c.id not in used and _is_copy(c, line, tolerance)), None
        )
        if copy is not None:
            used.add(copy.id)
            moved.add(line.id)
    # The cancel is exempt only when no sent dish is left behind: each one is on the other bill.
    # A dish voided before the join was a void of its own and stays so.
    left = [x for x in order.lines if x.sent_at is not None and x.void is None]
    cancels = {
        e.id
        for e in order.events
        if not left
        and e.kind is OrderEventKind.cancelled
        and e.data.get("reason") == "merged"
        and e.data.get("into_order_id") == str(target.id)
    }
    return AutoJoin(lines=frozenset(moved), events=frozenset(cancels))
