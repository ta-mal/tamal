"""#1539 item 1 (proposed, recommended default): a join's carry that reached the server before
the copy it carries onto was sent.

Two tablets fold one bill C into two bills of a table (C into B, C into A, `carried_voids`). A
manager takes B's copy off and B's tablet, which never saw A's copy, joins B into A: its copy of
the dish on A has the id A's tablet gave its own (`copy_of.stable_id`) and goes taken off and
unsent, so the server stores it with no PIN. When A's tablet's fold then reaches the server
without B, A's copy becomes sent under that carried void, a `pos.void` act its person may not
hold. The server leaves it out of the check, and only it, when everything below holds (what the
server checks when the fold reaches it first, `carried_voids._carried_now`, with the join held
and the fold new):

- the server held the copy unsent and taken off with this very void, by nobody's
  authorization, and did not hold the bill `permission_missing`; this push brings it sent;
- the server held a `merged_in` event on this order at the void's instant and by its person,
  from a bill S it held merged into this order with a `merged_out` into it at that instant
  (`copy_of.joins_into`, same table);
- S holds a line L taken off before that instant (`copy_of.before_join`) with a void the server
  held, on a bill not held `identity_unverified`, which would itself be allowed on this sent
  copy (`flags.may_void`); L is a fold copy (S's `copy_of` names the version it carries) and
  the copy is that version's on this order (`copy_of.copies_on`), L's dish, sent at L's instant;
- the copy is the copy of that version a fold made (`copy_of.Folds.made`, read on the order as
  this push leaves it): a `merged_in` event names it so, from a bill C the server held before
  this push (pushed with it, as a fold's bills are, or named by the held order's events),
  merged into this order or into S, holding a line of that version with the same dish.

The residual is `carried_voids`'s, no wider: a modified tablet can write the fold, but S's
take-off still needs a person allowed to take the dish off, and the corte ties the carry to it
(`corte_voids.carried_once`), so at most one dish per take-off goes unseen.
"""

import datetime as dt
from collections.abc import Iterable, Mapping
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, SyncFlag
from tamal_pos_core.copy_of import Folds, as_id, before_join, copies_on, joins_into
from tamal_pos_core.flags import Staff, may_void
from tamal_pos_core.merge_copies import copy_key
from tamal_pos_core.merge_voids import MergeSight


def unsent_carries(order: Order, held: Order) -> dict[UUID, set[UUID]]:
    """The lines the server held unsent and taken off by nobody's authorization at the instant
    and by the person of one of its held `merged_in` events, which `order` brings sent: each
    with the bills those events came from. What `sent_late` checks and the API reads."""
    if SyncFlag.permission_missing in held.flags:
        return {}
    joins: dict[tuple[dt.datetime, UUID], set[UUID]] = {}
    for event in held.events:
        source_id = as_id(event.data.get("from_order_id"))
        if event.kind is OrderEventKind.merged_in and source_id is not None:
            joins.setdefault((event.at, event.by), set()).add(source_id)
    sent = {x.id for x in order.lines if x.sent_at is not None}
    return {
        x.id: sources
        for x in held.lines
        if x.void is not None
        and x.sent_at is None
        and x.void.authorized_by is None
        and x.id in sent
        and (sources := joins.get((x.void.at, x.void.by))) is not None
    }


def late_sources_needed(order: Order, held: Order) -> set[UUID]:
    """The bills `sent_late` reads for `order`: the joined bills S of `unsent_carries`."""
    return {source for sources in unsent_carries(order, held).values() for source in sources}


def sent_late(
    order: Order,
    sight: MergeSight,
    held: Order | None,
    staff: Staff | None,
    tolerance: dt.timedelta,
) -> set[UUID]:
    """The lines of `order` (as merged now) whose void is a carry the server held on an unsent
    copy this push brings sent, tied to the take-off it carries (see the module)."""
    if held is None:
        return set()
    late = unsent_carries(order, held)
    if not late:
        return set()
    bills: Mapping[UUID, Order] = {**sight.sources, **sight.held}
    folds = Folds(order, bills)
    was = {x.id: x for x in held.lines}
    copies: dict[UUID, dict[UUID, list[tuple[OrderLine, UUID]]]] = {}
    found: set[UUID] = set()
    for copy in order.lines:
        before = was.get(copy.id)
        if copy.id not in late or before is None or copy.void != before.void:
            continue
        assert copy.void is not None and copy.sent_at is not None
        for source in _joined(late[copy.id], sight, held, copy.void.at):
            # L's void as the server held it, on a bill whose acts it could prove
            if SyncFlag.identity_unverified in source.flags:
                continue
            if source.id not in copies:
                off = [x for x in source.lines if x.void is not None]
                copies[source.id] = copies_on(source, order.id, off)
            if any(
                before_join(line.void, copy.void.at, tolerance)
                and copy_key(copy) == copy_key(line)
                and copy.sent_at == line.sent_at
                and folds.made(copy, version, source.id)
                and may_void(staff, copy, line.void)
                for line, version in copies[source.id].get(copy.id, ())
                if line.void is not None
            ):
                found.add(copy.id)
    return found


def _joined(
    sources: Iterable[UUID], sight: MergeSight, held: Order, at: dt.datetime
) -> list[Order]:
    """Of `sources`, the bills the server held merged into `held` at `at` (a `merged_out` into
    it at that instant, same table), as it held them before this push."""
    found = []
    for source_id in sorted(sources):
        source = sight.held.get(source_id) or sight.sources.get(source_id)
        if source is not None and at in joins_into(source, held):
            found.append(source)
    return found
