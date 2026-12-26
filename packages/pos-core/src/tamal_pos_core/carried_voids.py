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
  `authorized_by` holds `pos.void`);
- L is itself a fold copy: S's `copy_of` names the version L carries and L's own id is that
  version's on S (security round 4: a dish rung on S backs nothing); the copy is L's dish (item,
  quantity, price, tax rate, options) and L's version on this order: its id is
  `stable_id("line", version, order)` (`copy_of.copies_on`);
- the copy was sent at L's instant (round 3 review: a dish sent apart, or unsent on S, was
  cooked apart, and its take-off here stays for a manager; `sent_at` is the tablets' stamp, so
  this narrows honest double sends only);
- the copy is a fold copy the server held on this order before this push (`copy_of.Folds`):
  the same dish and `sent_at`, named as that version's copy in the `copy_of` of a `merged_in`
  event the server held here, from a bill C it holds (`MergeSight.sources`, read by
  `fold_sources_needed`, at most `MAX_FOLD_SOURCES` bills) merged into this order or into S,
  holding a line of that version. A tablet writes ids and `copy_of`, so neither proves anything
  until the server holds the fold. What is left (delta reviews of round 4): once a dish that
  reached S by any fold (an honest tap on an unmodified tablet is enough) is taken off on S with
  a manager's PIN, a modified tablet can, after the take-off, push a new line on another bill of
  the table with that dish's copy id there and its `sent_at`, plus a `merged_in` naming it as the
  copy from a fold of the real bill C (or of a made-up one), and then join S into it: that line
  is taken off with no PIN and no flag. Since #1539 item 8 (proposed, recommended default) the
  corte counts that void once with the take-off it carries when it ties the two from the bills
  (`corte_voids.carried_once`), so one such dish per take-off goes unseen, the take-off by its
  manager. The server's own receive times would not close it: a manager signed in on a modified
  tablet orders the copy, the take-off and the carry as it likes.

#1447 (proposed, recommended default): a take-off that raced a fold. A person takes a dish off S
while another tablet, which still saw it live, folds S into this order: the earlier void stands on
S and the fold's copy stays live here. The tablet that rang the dish carries it on later
(`foldRescue.ts` `carryRaced`): the copy's void by the person of a `merged_in` event from S at
its instant, with S's `merged_out` into this order at that instant (`_folded_again`). The server
leaves it out of the check only when this push comes from the device that rang S's line (its
`device_id`: security round 1), it held, before this push, S merged into this order by the fold
that made the copy (a held `merged_in` event from S, at an instant S was merged in, whose
`copy_of` names the copy as a version's, the copy's id that version's here, held with the same
dish and `sent_at`), and S holds a line of that version with the same dish and `sent_at`, taken
off by a person (not a fold's move) before that fold and before the carry (up to the clock
tolerance after, a faster tablet's clock; after the fold it never reaches: the fold's own
`merged` void is then the earlier one and stands, review round 2), with a void the server held
or this push proves that would be allowed on the copy (`_raced_now`). The marks may also be the
held fold's own, at its instant and by its person (security round 2): that needs the same tablet
and the same proven take-off, so it opens nothing past the residual below. A second fold of S
into this order by a tablet that had not seen the first writes its marks with the first fold's
ids, so they are not stored and its void stays held (#1539). As above: once a dish rung on S is
taken off with a manager's PIN, the tablet that rang it, modified, can fold S into this order
after the take-off with a "copy" it sends to the kitchen again and carry the void on to it with
no PIN; since #1539 item 8 the corte counts that void once with the take-off it carries.

#1539 item 1: a join's carry the server stored on an unsent copy that a later push brings sent is
tied the same way, the join held and the fold new (`late_copies.sent_late`). Item 2 (proposed):
a take-off of a dish unsent on S stays held (cooked apart). Item 3 (proposed): a carry on L
stands on its origin's take-off (`chain_carries.Joined.carries_origin`). Items 4 and 7
(proposed): a take-off the server held before this push came before the carry, and one it stored
before the fold came before the fold (and stands on S, the fold's move put back), whatever the
stamps say (`fold_receipts`).

#1539 item 7d (proposed, recommended default): nothing is taken with no PIN on a copy on a check
paid before the void (`paid_carries.on_paid_checks`), a join's carry included: a void there
would leave money nobody is told to give back, so the bill is held for a manager. Since #1539
item 9 a dish every check of a split shares (an equal split, or no seat in a split by seat) is on
a paid check when any check of the order took a payment before the void.

Each bill's `copy_of` is read once and copies are looked up by id (round 3 review), so the work
grows with the bills' lines and events, never with their product.

A void the server already accepted stays accepted: one the held document carries unchanged on a
line it held sent, at the instant of a held `merged_in` event, by nobody's authorization, when the
held order was not flagged `permission_missing` (a later push of the bill alone, S out of sight),
unless a later push leaves the copy on a check with a payment stamped at or before the void: it
brings such a payment, moves the copy onto a check that has one, or splits the bill so the copy
is shared by a check that has one (`paid_carries.on_paid_checks`, #1539 items 7d and 9).
A bill held for a carried void stays held whatever reaches the server later; a person clears it."""

import datetime as dt
from collections.abc import Iterable, Mapping
from functools import partial
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, OrderStatus, SyncFlag
from tamal_pos_core.chain_carries import Joined, Proven
from tamal_pos_core.chain_carries import taken_off as _taken_off
from tamal_pos_core.context import DEFAULT_CLOCK_SKEW_TOLERANCE
from tamal_pos_core.copy_of import (
    Folds,
    as_id,
    before_join,
    copies_in,
    copies_on,
    held_folds,
    joins_into,
    taken_off_by_version,
)
from tamal_pos_core.flags import Staff, may_void
from tamal_pos_core.fold_receipts import NO_RECEIPTS, FoldReceipts, before_carry, received_first
from tamal_pos_core.late_copies import late_sources_needed, sent_late
from tamal_pos_core.merge_copies import copy_key
from tamal_pos_core.merge_voids import MergeSight
from tamal_pos_core.paid_carries import on_paid_checks

MAX_FOLD_SOURCES = 50
"""#1444 review round 3: the most bills one push reads besides the ones it names, to tie the
voids it carries to the folds behind them (`fold_sources_needed`). Past it, it reads none: those
voids are held `permission_missing`, never refused."""


def _candidates(order: Order, held: Order) -> set[UUID]:
    """The sent lines `order` brings newly taken off by nobody's authorization, at the instant
    and by the person of one of its `merged_in` events: the voids a join may have carried. A line
    pushed unsent that the server holds sent counts as sent (skeptic round 4): the merge keeps
    the held instant, and a joining tablet that never pulled the copy writes it unsent."""
    joins = {
        (e.at, e.by) for e in (*order.events, *held.events) if e.kind is OrderEventKind.merged_in
    }
    had = {x.id for x in held.lines if x.void is not None}
    sent = {x.id for x in held.lines if x.sent_at is not None}
    return {
        x.id
        for x in order.lines
        if x.void is not None
        and (x.sent_at is not None or x.id in sent)
        and x.void.authorized_by is None
        and x.id not in had
        and (x.void.at, x.void.by) in joins
    }


def fold_sources_needed(pushed: Iterable[Order], stored: Mapping[UUID, Order]) -> list[UUID]:
    """The bills a push reads besides `stored` (what the server holds of the orders it names):
    for each stored order the push brings a void a join may have carried onto (`_candidates`),
    the bills of its held `merged_in` events whose `copy_of` names that line (`Folds.made` reads
    nothing else). None past `MAX_FOLD_SOURCES`: a push cannot make the server read a location's
    bills, and a void it cannot tie to a fold is held. It reads the pushed order, not the merged
    one `_carried_now` checks, so its list may under-read (that void is held), never read past
    the held folds that name a candidate and the joined bills of `late_copies` (#1539 item 1),
    at most `MAX_FOLD_SOURCES` bills."""
    # TODO: #1586 apply the cap per order, so one order past it holds no other order's carries.
    needed: set[UUID] = set()
    for order in pushed:
        held = stored.get(order.id)
        if held is None:
            continue
        # #1539 item 1: the joined bill behind a carry held on a copy this push sends
        needed |= late_sources_needed(order, held) - stored.keys()
        if len(needed) > MAX_FOLD_SOURCES:
            return []
        candidates = _candidates(order, held)
        if not candidates:
            continue
        for event in held.events:
            source_id = as_id(event.data.get("from_order_id"))
            if source_id is None or source_id in stored or source_id in needed:
                continue
            if candidates & copies_in([event]).keys():
                needed.add(source_id)
                if len(needed) > MAX_FOLD_SOURCES:
                    return []
    return sorted(needed)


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
) -> dict[tuple[dt.datetime, UUID], list[tuple[Order, Order | None]]]:
    """The bills S this push joins into `order`, each with what the server held of it, by the
    instant and the person of the join (each bill's events read once)."""
    found: dict[tuple[dt.datetime, UUID], list[tuple[Order, Order | None]]] = {}
    instants: dict[UUID, frozenset[dt.datetime]] = {}
    for event in order.events:
        if event.kind is not OrderEventKind.merged_in:
            continue
        source_id = as_id(event.data.get("from_order_id"))
        source = sight.orders.get(source_id) if source_id is not None else None
        if source is None:
            continue
        if source.id not in instants:
            instants[source.id] = joins_into(source, order)
        held = sight.held.get(source.id)
        joined = found.setdefault((event.at, event.by), [])
        if (
            event.at in instants[source.id]
            and _open(held)
            and all(s.id != source.id for s, _ in joined)
        ):
            joined.append((source, held))
    return found


def _folded_again(
    order: Order, sight: MergeSight, held: Order
) -> dict[tuple[dt.datetime, UUID], list[tuple[Order, Order]]]:
    """#1447: the bills S the server held merged into `order` already that this push marks
    folded into it again (a `merged_in` here and S's `merged_out` into it at one instant), each
    with what the server held of it, by the instant and the person of the mark. S is of this
    order's table as the server held both."""
    found: dict[tuple[dt.datetime, UUID], list[tuple[Order, Order]]] = {}
    instants: dict[UUID, frozenset[dt.datetime]] = {}
    for event in order.events:
        source_id = as_id(event.data.get("from_order_id"))
        if event.kind is not OrderEventKind.merged_in or source_id is None:
            continue
        held_source = sight.held.get(source_id) or sight.sources.get(source_id)
        if (
            held_source is None
            or held_source.merged_into_order_id != order.id
            or held_source.table_id != held.table_id
        ):
            continue
        source = sight.orders.get(source_id) or held_source
        if source_id not in instants:
            instants[source_id] = joins_into(source, order)
        joined = found.setdefault((event.at, event.by), [])
        if event.at in instants[source_id] and all(s.id != source_id for s, _ in joined):
            joined.append((source, held_source))
    return found


def _raced_now(
    order: Order,
    sight: MergeSight,
    held: Order,
    candidates: set[UUID],
    staff: Staff | None,
    proven: Proven,
    tolerance: dt.timedelta,
    device: UUID | None,
    receipts: FoldReceipts,
) -> set[UUID]:
    """#1447: the candidates a mark (a later one, or the held fold's own) of a bill S the server
    held merged into `order` carries: the server held the fold of S that made the copy
    (`held_folds`: a `merged_in` event from S at an instant the held S was merged in, naming the
    copy as a version V's, held with the same dish and `sent_at`), and S holds a line of V with
    the same dish and `sent_at`, rung on the pushing `device` (only the tablet that rang it
    carries it on: security round 1), taken off by a person before that fold and before the
    mark, with a void the server held or this push proves that would be allowed on the copy.
    #1539 items 4 and 7: before the fold by the stamps or by the server's receipts, before the
    mark by the stamps or held before this push (`fold_receipts`)."""
    again = _folded_again(order, sight, held)
    if not again or device is None:
        return set()
    folds = held_folds(held)
    was = {x.id: x for x in held.lines}
    per_source: dict[UUID, tuple[frozenset[dt.datetime], dict[UUID, list[OrderLine]]]] = {}
    kept: dict[UUID, dict[UUID, OrderLine]] = {}
    found: set[UUID] = set()
    for copy in order.lines:
        before = was.get(copy.id)
        if copy.id not in candidates or copy.void is None or before is None:
            continue
        if copy_key(before) != copy_key(copy) or before.sent_at != copy.sent_at:
            continue
        for source, held_source in again.get((copy.void.at, copy.void.by), ()):
            if source.id not in per_source:
                per_source[source.id] = (
                    joins_into(held_source, held),
                    taken_off_by_version(source),
                )
                kept[source.id] = {x.id: x for x in held_source.lines}
            folded, offs = per_source[source.id]
            if any(
                fold in folded
                and from_id == source.id
                and line.device_id == device
                and copy_key(line) == copy_key(copy)
                and line.sent_at == copy.sent_at
                and line.void is not None
                and (
                    before_join(line.void, fold, tolerance)
                    or received_first(line.void, kept[source.id].get(line.id), event, receipts)
                )
                and before_carry(line.void, copy.void.at, tolerance, kept[source.id].get(line.id))
                and may_void(staff, copy, line.void)
                and _taken_off(line, held_source, kept[source.id], proven)
                for fold, from_id, version, event in folds.get(copy.id, ())
                for line in offs.get(version, ())
            ):
                found.add(copy.id)
    return found


def _carried_now(
    order: Order,
    sight: MergeSight,
    held: Order | None,
    staff: Staff | None,
    proven: Proven,
    tolerance: dt.timedelta,
    device: UUID | None,
    chains: bool,
    receipts: FoldReceipts,
) -> set[UUID]:
    if held is None:  # no fold copy the server held: nothing is carried
        return set()
    candidates = _candidates(order, held)
    if not candidates:
        return set()
    joins = _joins(order, sight)
    folds = Folds(held, sight.sources)
    # each bill's lines taken off, by their copy's id on this order, and as the server held it
    copies: dict[UUID, dict[UUID, list[tuple[OrderLine, UUID]]]] = {}
    kept: dict[UUID, dict[UUID, OrderLine]] = {}
    chained: dict[UUID, Joined | None] = {}
    found = _raced_now(order, sight, held, candidates, staff, proven, tolerance, device, receipts)
    for copy in order.lines:
        if copy.id not in candidates:
            continue
        assert copy.void is not None and copy.sent_at is not None
        for source, held_source in joins.get((copy.void.at, copy.void.by), ()):
            # the table as the server held it: a push that moves a bill and joins it proves nothing
            if (held_source or source).table_id != held.table_id:
                continue
            if source.id not in copies:
                off = [x for x in source.lines if x.void is not None]
                copies[source.id] = copies_on(source, order.id, off)
                kept[source.id] = {x.id: x for x in held_source.lines} if held_source else {}
                # #1539 item 3: its own carries (never a chain: no loop), read once, when needed
                own = partial(
                    carried_voids,
                    source,
                    sight,
                    held_source,
                    staff,
                    proven,
                    tolerance,
                    receipts=receipts,
                )
                chained[source.id] = (
                    Joined(held_source, sight.sources, partial(own, device, chains=False))
                    if chains and held_source
                    else None
                )
            joined = chained[source.id]
            for line, version in copies[source.id].get(copy.id, ()):
                assert line.void is not None
                if (
                    # #1539 item 7: or the server held the take-off before this push
                    before_carry(line.void, copy.void.at, tolerance, kept[source.id].get(line.id))
                    and copy_key(copy) == copy_key(line)
                    and copy.sent_at == line.sent_at  # sent with L, by the tablets' stamps
                    and folds.made(copy, version, source.id)
                    and (
                        may_void(staff, copy, line.void)
                        or (
                            joined is not None
                            and joined.carries_origin(copy, version, line, folds, staff, tolerance)
                        )
                    )
                    and _taken_off(line, held_source, kept[source.id], proven)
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
    device: UUID | None = None,
    *,
    chains: bool = True,
    receipts: FoldReceipts = NO_RECEIPTS,
) -> frozenset[UUID]:
    """The lines of `order` (as merged now) whose void is a person's void a join carried, which
    `pos.void` leaves out (see the module). `held`: what the server held before this push;
    `proven`: whether this push proves an act (a manager's PIN behind a take-off); `tolerance`:
    the clock tolerance (a take-off stamped up to it after the join counts as before it);
    `device`: the pushing device (#1447: only the tablet that rang a dish carries on a take-off
    that raced a fold; None carries none); `chains`: read a carry of a carry (#1539 item 3);
    `receipts`: the server's own receipts of held voids and events (#1539 items 4 and 7)."""
    now = (
        _carried_now(order, sight, held, staff, proven, tolerance, device, chains, receipts)
        | sent_late(order, sight, held, staff, tolerance)
        if sight is not None
        else set()
    )
    return frozenset((now | _accepted_before(order, held)) - on_paid_checks(order, held))
