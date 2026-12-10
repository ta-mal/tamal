"""#481 (follow-up of #463, proposed, the recommended default): the lines a table merge copies.

A line id belongs to one order, so when two tables are merged the app voids the emptied order's
lines and adds them to the other order as new lines. Each copy is a line the server has not
received, so `price_changed` (`tamal_pos_core.prices.rung_off_menu`) would check it against the
menu, and after a price rise an honest merge was held, though nobody rang anything off the menu.

A new line of an order is a copy, and is checked against the line it came from instead of the
menu, when an order merged into it (`merged_into_order_id`) holds the same line as the server
stored it before this push: same item, quantity, price, tax rate and options. That line was
checked when the server first received it. Only:

- a line of a merged-in order that does not carry `price_changed` (a line that was itself off
  the menu proves nothing) and is not superseded;
- live, or voided by the merge itself: a void at or after the order's first `merged_out` event,
  less `PushContext.clock_skew_tolerance` (a void well before the merge was not moved);
- one copy per such line: lines the order already holds that match and were created at or
  after the earliest merge use theirs up first (a copy stored by an earlier push).

What the order merged in has gained in this same push is new to the server too, and backs
nothing.
"""

import datetime as dt
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, SyncFlag

type LineKey = tuple[UUID, Decimal, int, Decimal, tuple[tuple[UUID, UUID, int, int], ...]]


@dataclass(frozen=True, slots=True)
class MergedIn:
    """An order merged into the one being merged, as far as its copies need it."""

    lines: Sequence[OrderLine]
    """Its lines as the server held them before this push."""
    merged_at: dt.datetime | None
    """Its earliest `merged_out` event (held or pushed). None: it has none."""


def _key(line: OrderLine) -> LineKey:
    options = sorted((m.group_id, m.option_id, m.price_delta, m.qty) for m in line.modifiers)
    return (line.menu_item_id, line.qty, line.price, line.tax_rate, tuple(options))


def sources_of(
    target: UUID, stored: Iterable[Order], pushed: Mapping[UUID, Order]
) -> list[MergedIn]:
    """The orders merged into `target`, from the stored orders `stored` (each as the server held
    it before this push), with what `pushed` brings for the same ids: the merge's target is the
    lower of the two when they differ, as `merge._merged_into` settles it."""
    found: list[MergedIn] = []
    for held in stored:
        if held.id == target or SyncFlag.price_changed in held.flags:
            continue
        sent = pushed.get(held.id)
        targets = [held.merged_into_order_id]
        events = list(held.events)
        if sent is not None:
            targets.append(sent.merged_into_order_id)
            events += sent.events
        if min((x for x in targets if x is not None), default=None) != target:
            continue
        outs = [e.at for e in events if e.kind is OrderEventKind.merged_out]
        found.append(MergedIn(lines=held.lines, merged_at=min(outs, default=None)))
    return found


def copied_lines(
    stored: Order | None,
    merged: Order,
    sources: Sequence[MergedIn],
    *,
    tolerance: dt.timedelta,
) -> frozenset[UUID]:
    """The ids of the lines of `merged` the server had not received (`stored` is what it had)
    that are copies of a line of `sources` (see the module)."""
    available: Counter[LineKey] = Counter()
    for source in sources:
        for line in source.lines:
            if line.superseded_by is not None:
                continue
            if line.void is not None and (
                source.merged_at is None or line.void.at < source.merged_at - tolerance
            ):
                continue
            available[_key(line)] += 1
    if not available:
        return frozenset()
    merges = [s.merged_at for s in sources if s.merged_at is not None]
    since = min(merges) if len(merges) == len(sources) else None
    seen = {line.id for line in stored.lines} if stored is not None else set()
    for line in stored.lines if stored is not None else ():
        key = _key(line)
        if available[key] > 0 and (since is None or line.created_at >= since):
            available[key] -= 1
    copies: set[UUID] = set()
    for line in merged.lines:
        key = _key(line)
        if line.id not in seen and available[key] > 0:
            available[key] -= 1
            copies.add(line.id)
    return frozenset(copies)
