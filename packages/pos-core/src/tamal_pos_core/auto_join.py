"""#1271 (proposed, recommended default): an automatic join of two bills of one table needs no
manager's PIN, though dishes were already sent.

A join voids the sent dishes of the bill it ends and copies them onto the other bill, then
cancels the first. Each of those is a `pos.void` act, so a waiter's join is held
`permission_missing`. When two tablets opened one free table at once, nobody threw anything
away: the dishes moved between two bills of one party. The server therefore leaves those acts
out of the `pos.void` check, and only those, when everything below holds (the narrowest
exception; any other case keeps the old rule):

- the bill is merged into another one of the same table (both have a `table_id`), and that
  bill is in the same push (a copy is new only there);
- both were opened at most `WINDOW` apart (`opened_at` is set once, so no tablet can move it);
- neither has any payment (a reversed one too), discount (the order's or a dish's) or split;
- the bill's `merged_out` event (into the other bill) and the other bill's `merged_in` event
  (from this bill) of one instant are both marked `data.automatic: true` by the tablet;
- the void is of a dish voided at that instant for which the other bill holds a copy the push
  brings: a line the server did not hold, created exactly at that instant (the tablet writes
  the void and the copies at one `at`), with the dish's item, quantity, price, tax rate and
  options and the dish's `sent_at`, live. One copy covers one dish, across every bill of the
  push merged into that one (`moved_lines` shares them out the same way);
- the cancel is the one the join made (`data.reason` is `merged` and `data.into_order_id` the
  other bill), with no sent dish left live on the bill. A reopened bill's cancel is still held
  by the cancel-cycle rule (`cancel_cycle`).

A bill the server already accepted stays accepted: a void of a sent dish and a cancel that the
held document carries unchanged, held with no `permission_missing`, are not asked again. So a
push repeated after a lost answer, or one that comes after a payment on the other bill, does not
hold what was clean.

The marks are the tablet's word, like every fact; what the server checks is what they exempt:
dishes that stand on the other bill, new with this push.
"""

import datetime as dt
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, OrderStatus, SyncFlag
from tamal_pos_core.cancel_cycle import came_to_nothing
from tamal_pos_core.merge_copies import copy_key
from tamal_pos_core.merge_voids import MergeSight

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


def _instants(order: Order, kind: OrderEventKind, key: str, other: UUID) -> set[dt.datetime]:
    """The instants of `order`'s automatic events of `kind` whose `data[key]` names `other`."""
    return {
        e.at
        for e in order.events
        if e.kind is kind and e.data.get("automatic") is True and e.data.get(key) == str(other)
    }


def _already_accepted(order: Order, held: Order | None) -> AutoJoin:
    """The join's own acts `held` already carries, unchanged, when `held` was clean: a sent
    dish's void by nobody's authorization dated at the bill's automatic `merged_out` event into
    the bill it is merged into (that event held too), and the `merged` cancel into it. Nothing
    else: a void or cancel of any other kind is judged on its own every time."""
    into = order.merged_into_order_id
    if (
        held is None
        or into is None
        or held.merged_into_order_id != into
        or SyncFlag.permission_missing in held.flags
        or came_to_nothing(held)
    ):
        return NO_AUTO_JOIN
    held_out = {e.id for e in held.events if e.kind is OrderEventKind.merged_out}
    instants = {
        e.at
        for e in order.events
        if e.id in held_out
        and e.data.get("automatic") is True
        and e.data.get("into_order_id") == str(into)
    }
    voids = {x.id: x for x in held.lines if x.void is not None and x.sent_at is not None}
    lines = {
        x.id
        for x in order.lines
        if x.void is not None
        and x.void.authorized_by is None
        and x.void.at in instants
        and (kept := voids.get(x.id)) is not None
        and kept.void == x.void
        and kept.sent_at == x.sent_at
    }
    # The cancel stays accepted only while no sent dish is live on the bill and no payment is new.
    paid = {x.id for x in held.payments}
    unchanged = not any(x.sent_at is not None and x.void is None for x in order.lines) and all(
        x.id in paid for x in order.payments
    )
    held_cancels = {
        e.id
        for e in held.events
        if e.kind is OrderEventKind.cancelled
        and e.authorized_by is None
        and e.data.get("reason") == "merged"
        and e.data.get("into_order_id") == str(into)
    }
    return AutoJoin(
        lines=frozenset(lines),
        events=frozenset(e.id for e in order.events if e.id in held_cancels and unchanged),
    )


MAX_CHAIN = 8
"""How many bills a chain of automatic folds is followed through (#1393); longer is a loop."""


def _is_held(held: Order) -> bool:
    """The server held this bill for a manager: its join's acts were not accepted."""
    return SyncFlag.permission_missing in held.flags


def _near_the_end(order: Order, target: Order, sight: MergeSight) -> bool:
    """A chain of folds ends at an open bill that `order` was also opened within `WINDOW` of
    (each hop alone near its neighbour would let the time between bills add up)."""
    seen = {order.id}
    bill = target
    for _ in range(MAX_CHAIN):
        if bill.id in seen:
            return False
        seen.add(bill.id)
        if bill.status is OrderStatus.open:
            return abs(order.opened_at - bill.opened_at) <= WINDOW
        onward = (
            None
            if bill.merged_into_order_id is None
            else sight.orders.get(bill.merged_into_order_id)
        )
        if onward is None:
            return False
        bill = onward
    return False


def _joined(order: Order, sight: MergeSight, depth: int = 0) -> AutoJoin:
    into = order.merged_into_order_id
    target = None if into is None else sight.orders.get(into)
    if target is None or target.id == order.id:
        return NO_AUTO_JOIN
    # The dishes must land on a bill still open: a bill a manager cancelled has nobody to pay them.
    # #1393: a bill that was itself folded away (a chain of folds) still takes a copy that it
    # moved on by an automatic join of this push (below); it takes no live one.
    folded_on = target.status is OrderStatus.cancelled and target.merged_into_order_id is not None
    if target.status is not OrderStatus.open and not folded_on:
        return NO_AUTO_JOIN
    if order.table_id is None or order.table_id != target.table_id:
        return NO_AUTO_JOIN
    if abs(order.opened_at - target.opened_at) > WINDOW or not (_plain(order) and _plain(target)):
        return NO_AUTO_JOIN
    held = sight.held.get(target.id)
    had = {x.id for x in held.lines} if held is not None else set()
    onward = (
        _joined(target, sight, depth + 1).lines
        if folded_on and depth < MAX_CHAIN
        else frozenset[UUID]()
    )
    if folded_on and not _near_the_end(order, target, sight):
        return NO_AUTO_JOIN

    def _pool(*, again: bool) -> list[OrderLine]:
        """The copies on the target a source may use: lines new to the server, and (`again`) the
        ones it held too, for a source it holds flagged `permission_missing`: its voids were
        never accepted, so the copies it held for them are not used up (#1393: the pushes of a
        chain reach the server one by one, and a hop held before the rest arrived must clear)."""
        return sorted(
            (
                x
                for x in target.lines
                if (again or x.id not in had)
                and x.superseded_by is None
                # live on an open bill, or moved on from the folded one by an exempt void of its own
                and ((x.void is None and not folded_on) or (x.void is not None and x.id in onward))
            ),
            key=lambda x: (x.created_at, x.id),
        )

    fresh, again = _pool(again=False), _pool(again=True)
    used: set[UUID] = set()
    moved: set[UUID] = set()
    # Every bill of the push merged into the target shares its copies, in a fixed order.
    sources = {o.id: o for o in sight.orders.values() if o.merged_into_order_id == target.id}
    sources[order.id] = order
    for source_id in sorted(sources):
        source = sources[source_id]
        if source_id == target.id:
            continue
        # A bill the rules leave out still takes its copies, so no other bill can use them.
        eligible = (
            _plain(source)
            and source.table_id == target.table_id
            and abs(source.opened_at - target.opened_at) <= WINDOW
        )
        instants = _instants(source, OrderEventKind.merged_out, "into_order_id", target.id)
        instants &= _instants(target, OrderEventKind.merged_in, "from_order_id", source.id)
        held_source = sight.held.get(source_id)
        pool = again if held_source is not None and _is_held(held_source) else fresh
        for line in sorted(source.lines, key=lambda x: (x.created_at, x.id)):
            if line.void is None or line.void.at not in instants:
                continue
            copy = next(
                (
                    c
                    for c in pool
                    if c.id not in used
                    and copy_key(c) == copy_key(line)
                    and c.created_at == line.void.at
                    and c.sent_at == line.sent_at
                ),
                None,
            )
            if copy is not None:
                used.add(copy.id)
                if source_id == order.id and eligible:
                    moved.add(line.id)
    instants = _instants(order, OrderEventKind.merged_out, "into_order_id", target.id)
    instants &= _instants(target, OrderEventKind.merged_in, "from_order_id", order.id)
    # The cancel is exempt only when no sent dish is left behind: each one is on the other bill.
    # A dish voided before the join was a void of its own and stays so.
    left = [x for x in order.lines if x.sent_at is not None and x.void is None]
    cancels = {
        e.id
        for e in order.events
        if instants
        and not left
        and e.kind is OrderEventKind.cancelled
        and e.data.get("reason") == "merged"
        and e.data.get("into_order_id") == str(target.id)
    }
    return AutoJoin(lines=frozenset(moved), events=frozenset(cancels))


def auto_join_of(order: Order, sight: MergeSight) -> AutoJoin:
    """The acts of `order` (as merged now) an automatic join exempts; empty when it is none."""
    held = sight.held.get(order.id)
    now = _joined(order, sight)
    before = _already_accepted(order, held)
    return AutoJoin(lines=now.lines | before.lines, events=now.events | before.events)
