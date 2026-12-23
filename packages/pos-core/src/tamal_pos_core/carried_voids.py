"""#1444 (proposed, recommended default): a join carries a person's void to the copy of the same
dish on the bill that stays.

Two tablets can fold one bill C into two bills of a table, one each (C into B while away, C into
A by a tap): each of A and B then holds a copy of C's dish, with the id made from the dish's
version and the bill (`copy_of.stable_id`). When a manager takes the copy on B off and B then
joins A, the join writes that void on A's copy too, at the join's instant, by the person joining,
with nobody's PIN (`foldCopies.ts` `carriedVoid`). On a sent copy that is a `pos.void` act the
joiner may not hold; the server leaves it out of the check, and only it, when everything below
holds (any other void keeps the rule, and the bill that stays is held `permission_missing`):

- the void names nobody's authorization, is by the person of a `merged_in` event of this order
  from a bill S, and is dated exactly at that event;
- S, as this push leaves it, is merged into this order with a `merged_out` event into it at that
  instant, and the server held S open and unmerged, or never held it: this push is the one that
  joins them. S is on this order's table as the server held both (S as pushed when never held);
- the void is new with this push: the server did not hold that line taken off;
- S holds a line L taken off before that instant (or up to the clock tolerance after it, a
  faster tablet's clock, when it is not the join's own void: `copy_of.before_join`), with a void
  the server already held unchanged (on a bill not held `identity_unverified`) or that this push
  proves, which would itself be allowed on this sent copy (`flags.may_void`: its `by` or its
  `authorized_by` holds `pos.void`; a waiter's take-off of a dish that was unsent on S but is sent
  here stays for a manager);
- the copy is L's dish (item, quantity, price, tax rate, options) and L's version on this order:
  its id is `stable_id("line", version, order)`, the version being what S's `copy_of` says L
  carries when L's own id is that version's on S, else L itself (`copy_of.backs`);
- the copy is a fold copy the server held on this order before this push (`copy_of.fold_copy`):
  the same dish and `sent_at`, named as that version's copy in the `copy_of` of a `merged_in`
  event the server held here, from a bill C it holds (`MergeSight.sources`) merged into this
  order or into S, holding a line of that version. A tablet writes ids and `copy_of`, so neither
  proves anything until the server holds the fold. What is left: a tablet that makes a real fold
  of a bill C holding a line made to look like that version can still fake the shape.

A void the server already accepted stays accepted: one the held document carries unchanged on a
line it held sent, at the instant of a held `merged_in` event, by nobody's authorization, when the
held order was not flagged `permission_missing` (a later push of the bill alone, S out of sight).
A bill held for a carried void stays held whatever reaches the server later; a person clears it.
"""

import datetime as dt
from collections.abc import Callable, Iterable
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, OrderStatus, SyncFlag
from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE
from tamal_pos_core.copy_of import as_id, backs, before_join, fold_copy, joined_at, version_of
from tamal_pos_core.flags import Staff, may_void
from tamal_pos_core.identity import Act, void_act
from tamal_pos_core.merge_voids import MergeSight

type Proven = Callable[[Act], bool]


def _open(held: Order | None) -> bool:
    """The server never held the bill, or held it open, unmerged and with no end."""
    return held is None or (
        held.status is OrderStatus.open
        and held.merged_into_order_id is None
        and held.closed_at is None
        and held.cancelled_at is None
    )


def _joins(
    order: Order, sight: MergeSight
) -> Iterable[tuple[Order, Order | None, dt.datetime, UUID]]:
    """Each bill S this push joins into `order`, what the server held of it, and the instant and
    the person of the join."""
    for event in order.events:
        if event.kind is not OrderEventKind.merged_in:
            continue
        source_id = as_id(event.data.get("from_order_id"))
        source = sight.orders.get(source_id) if source_id is not None else None
        if source is None or not joined_at(source, order, event.at):
            continue
        held = sight.held.get(source.id)
        if _open(held):
            yield source, held, event.at, event.by


def _taken_off(line: OrderLine, held: Order | None, proven: Proven) -> bool:
    """L's void stands: the server held it unchanged, or this push proves it."""
    assert line.void is not None
    was = next((x for x in held.lines if x.id == line.id), None) if held is not None else None
    if (
        held is not None
        and was is not None
        and was.void == line.void
        and SyncFlag.identity_unverified not in held.flags
    ):
        return True
    return proven(void_act(line.id, line.void))


# TODO: #1447 a sent copy reaching the server after the join that carried a void onto it (the
# other bill out of that push), and a take-off of a dish unsent there, are still held.
def _carried_now(
    order: Order,
    sight: MergeSight,
    held: Order | None,
    staff: Staff | None,
    proven: Proven,
    tolerance: dt.timedelta,
) -> set[UUID]:
    if held is None:  # no fold copy the server held: nothing is carried
        return set()
    had = {x.id for x in held.lines if x.void is not None}
    lines = [
        x for x in order.lines if x.void is not None and x.sent_at is not None and x.id not in had
    ]
    found: set[UUID] = set()
    for source, held_source, at, by in _joins(order, sight):
        # the table as the server held it: a push that moves a bill and joins it proves nothing
        if (held_source or source).table_id != held.table_id:
            continue
        for line in source.lines:
            if line.void is None or not before_join(line.void, at, tolerance):
                continue
            version = version_of(source, line)
            for copy in lines:
                assert copy.void is not None
                if (
                    copy.void.at == at
                    and copy.void.by == by
                    and copy.void.authorized_by is None
                    and backs(source, line, copy, order.id)
                    and fold_copy(held, copy, version, sight.sources, source.id)
                    and may_void(staff, copy, line.void)
                    and _taken_off(line, held_source, proven)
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
    order: Order,
    sight: MergeSight | None,
    held: Order | None,
    staff: Staff | None,
    proven: Proven,
    tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE,
) -> frozenset[UUID]:
    """The lines of `order` (as merged now) whose void is a person's void a join carried, which
    `pos.void` leaves out (see the module). `held`: what the server held before this push;
    `proven`: whether this push proves an act (a manager's PIN behind a take-off); `tolerance`:
    the clock tolerance (a take-off stamped up to it after the join counts as before it)."""
    now = _carried_now(order, sight, held, staff, proven, tolerance) if sight is not None else set()
    return frozenset(now | _accepted_before(order, held))
