"""#481 (follow-up of #463, proposed, the recommended default): the lines a table merge copies.

A line id belongs to one order, so when two tables are merged the app voids the emptied order's
lines and adds them to the other order as new lines. Each copy is a line the server has not
received, so `price_changed` (`tamal_pos_core.prices.rung_off_menu`) would check it against the
menu, and after a price rise an honest merge was held, though nobody rang anything off the menu.

A new line of an order is a copy, and is checked against the line it came from instead of the
menu, when the same push merges into it an order that held the same line as the server stored
it before this push: same item, quantity, price, tax rate and options. That line was checked
when the server first received it. Only an order that:

- the server held unmerged, with no `merged_out` event, no end (`closed_at` and
  `cancelled_at` empty: a closed or cancelled order is not a table being merged) and without
  `price_changed` (a line that was itself off the menu proves nothing) or, since #517
  (proposed), `unknown_menu_item` (a line of an unknown item was never price-checked);
- this push merges into this order (`merged_into_order_id`) with its `merged_out` event, as the
  server merges it (`merge_push` merges these orders first): one the server rejects stays live
  and unmerged and backs nothing, and of two targets sent the one the server keeps counts. A
  merge is set once, so an order already merged backs nothing in a later push, whatever
  target it is sent with, and no line backs copies twice. When the caller then fails to store
  it, it flags the order its lines kept from `price_changed` (`PushMerge.backed_by`);
- is of the business date every new line of this order is checked on
  (`prices.days_checked`: an order of another day, or a backdated one, backs nothing);

and only its lines that are not superseded (since #1444, #1445: a superseded line backs only a
copy that charges nothing, and one the server held taken off only a copy taken off, see
`copied_lines`), that the
server held live and that this push voids
at or after the `merged_out` event less `PushContext.clock_skew_tolerance` (a live line was not
moved), with a void that is not prepared (#626, proposed: a dish thrown away was not moved).
A copy is created at or after the earliest such merge, less the same tolerance (a line rung
before the merge is no copy of it). One copy per such line: lines the
order already holds that match and were created since then use theirs up first (copies stored
by an earlier push), so a copy dated before the merge is checked against the menu, and one dated
after it uses up its line for good.

What the order merged in has gained in this same push is new to the server too, and backs
nothing.
"""

import datetime as dt
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID

from tamal_contracts.catalog import MenuItemKind
from tamal_contracts.pos import Order, OrderEventKind, OrderLine, SyncFlag

type LineKey = tuple[UUID, Decimal, int, Decimal, tuple[tuple[UUID, UUID, int, int], ...]]


@dataclass(frozen=True, slots=True)
class MergedIn:
    """An order merged into the one being merged, as far as its copies need it."""

    id: UUID
    lines: Sequence[OrderLine]
    """Its lines as the server held them before this push."""
    voided: Mapping[UUID, dt.datetime]
    """When this push voids each of those lines that the server held live."""
    merged_at: dt.datetime
    """Its earliest `merged_out` event, which this push brings."""
    business_date: dt.date


def copy_key(line: OrderLine) -> LineKey:
    """What a copy has the same as its line: item, quantity, price, tax rate and options."""
    options = sorted((m.group_id, m.option_id, m.price_delta, m.qty) for m in line.modifiers)
    return (line.menu_item_id, line.qty, line.price, line.tax_rate, tuple(options))


type BackingKey = tuple[LineKey, MenuItemKind | None]


def backing_key(line: OrderLine) -> BackingKey:
    """TM-2277 ("descuento-grupo"), review round 2: what a copy that skips the menu check has the
    same as the line that backs it: `copy_key` and its kind (`OrderLine.kind`), since the kind
    decides whether "Solo comida" or "Solo bebidas" takes money off it. A copy that says another
    kind than its line is a new line, checked against the menu (price and kind) like any other;
    an honest copy keeps its line's kind even after the owner changed the item's kind."""
    return (copy_key(line), line.kind)


def _source(target: UUID, held: Order, merged: Order | None) -> MergedIn | None:
    # #517 (proposed): held with an unknown item, its lines were never price-checked.
    unchecked = SyncFlag.price_changed in held.flags or SyncFlag.unknown_menu_item in held.flags
    if held.id == target or unchecked:
        return None
    if held.closed_at is not None or held.cancelled_at is not None:
        return None
    # Only the push that merges it: the server held it unmerged, and after this push holds it
    # merged into the target (a merge is set once: of two targets sent, the one it keeps).
    if held.merged_into_order_id is not None or merged is None:
        return None
    if merged.merged_into_order_id != target:
        return None
    held_outs = [e for e in held.events if e.kind is OrderEventKind.merged_out]
    outs = [e.at for e in merged.events if e.kind is OrderEventKind.merged_out]
    if held_outs or not outs:
        return None
    was_live = {x.id for x in held.lines if x.void is None}
    # #626 (proposed): a void that stands as prepared threw the dish away (a merge's own void of
    # a moved line is stored not prepared, `merge_voids`), so it backs no copy: a line like it
    # on the target is a new sale, checked against the menu.
    voided = {
        x.id: x.void.at
        for x in merged.lines
        if x.void is not None and x.id in was_live and not x.void.was_prepared
    }
    return MergedIn(
        id=held.id,
        lines=held.lines,
        voided=voided,
        merged_at=min(outs),
        business_date=held.business_date,
    )


def sources_of(
    target: UUID, stored: Iterable[Order], merged: Mapping[UUID, Order]
) -> list[MergedIn]:
    """The orders this push merges into `target` that may back its copies (see the module),
    from the stored orders the push names, `stored` (each as the server held it before this
    push), and `merged`: what the server holds for them after this push, by id. One the push
    rejects, or does not change, is missing there, so it backs nothing: the server holds it
    live and unmerged, and it must not back copies now and again in a later push."""
    found = (_source(target, held, merged.get(held.id)) for held in stored)
    return [x for x in found if x is not None]


def _kind(line: OrderLine) -> int:
    """0: the line charges; 1: superseded, live; 2: taken off."""
    if line.void is not None:
        return 2
    return 0 if line.superseded_by is None else 1


def copied_lines(
    stored: Order | None,
    merged: Order,
    sources: Sequence[MergedIn],
    *,
    days: Sequence[dt.date],
    tolerance: dt.timedelta,
) -> frozenset[UUID]:
    """The ids of the lines of `merged` the server had not received (`stored` is what it had)
    that are copies of a line of `sources` (see the module). `days`: the business dates its new
    lines are checked on."""
    # #1444, #1445 (proposed, recommended default): a superseded line, and a line the server held
    # taken off, back a copy too, but only one that charges nothing either (superseded or
    # voided). Since #1440 a fold writes, with a changed version, copies of its earlier versions,
    # superseded as on the bill they came from, and since #1444 copies of the dishes taken off,
    # taken off. Each such line was checked when the server first received it, and a line that
    # charges can still only be backed by a line that did. Lines that charge pick first, so a copy
    # that charges nothing never takes the slot of one that does. A line whose price a manager
    # approved backs no superseded copy: a later version's take-off can make it charge again, and
    # the approval is not proved again then. A copy taken off never charges again, so any line
    # backs it, and a line taken off backs only such a copy (round 3 review: its own copy, taken
    # off with no approval, must not back a superseded copy one fold later). Copies that charge
    # pick first, then superseded ones, then those taken off.
    live: Counter[BackingKey] = Counter()  # lines that charged, with no approval
    live_approved: Counter[BackingKey] = Counter()
    quiet: Counter[BackingKey] = Counter()  # superseded live lines, with no approval
    quiet_approved: Counter[BackingKey] = Counter()
    off: Counter[BackingKey] = Counter()  # lines taken off, with no approval
    off_approved: Counter[BackingKey] = Counter()
    counted = [s for s in sources if all(day == s.business_date for day in days)]
    for source in counted:
        for line in source.lines:
            voided = source.voided.get(line.id)
            approved = line.price_approval is not None
            if line.void is not None:
                (off_approved if approved else off)[backing_key(line)] += 1
            elif voided is not None and voided >= source.merged_at - tolerance:
                if line.superseded_by is None:
                    (live_approved if approved else live)[backing_key(line)] += 1
                else:
                    (quiet_approved if approved else quiet)[backing_key(line)] += 1
    if not any((live, live_approved, quiet, quiet_approved, off, off_approved)):
        return frozenset()
    since = min(s.merged_at for s in counted) - tolerance
    seen = {line.id for line in stored.lines} if stored is not None else set()
    mine = [(True, x) for x in (stored.lines if stored is not None else ())]
    mine += [(False, x) for x in merged.lines if x.id not in seen]
    copies: set[UUID] = set()
    pools_of = (
        (live_approved, live),  # a copy that charges
        (quiet, live),  # superseded: never an approved line nor one taken off
        (off_approved, off, quiet_approved, quiet, live_approved, live),  # taken off
    )
    for kind, pools in enumerate(pools_of):
        for held, line in mine:
            if _kind(line) != kind or line.created_at < since:
                continue
            key = backing_key(line)
            pool = next((p for p in pools if p[key] > 0), None)
            if pool is not None:
                pool[key] -= 1
                if not held:
                    copies.add(line.id)
    return frozenset(copies)
