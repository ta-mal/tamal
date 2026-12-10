"""#481 (follow-up of #463, proposed, the recommended default): the lines a table merge copies.

A line id belongs to one order, so when two tables are merged the app voids the emptied order's
lines and adds them to the other order as new lines. Each copy is a line the server has not
received, so `price_changed` (`tamal_pos_core.prices.rung_off_menu`) would check it against the
menu, and after a price rise an honest merge was held, though nobody rang anything off the menu.

A new line of an order is a copy, and is checked against the line it came from instead of the
menu, when an order merged into it holds the same line as the server stored it before this push:
same item, quantity, price, tax rate and options. That line was checked when the server first
received it. Only an order merged into this one that:

- the server held with no end (`closed_at` and `cancelled_at` empty: a closed or cancelled
  order is not a table being merged) and without `price_changed` (a line that was itself off
  the menu proves nothing);
- names this order as where it merged, as the server holds it or as this push first sets it (a
  merge is set once: an order sent with another target than the one stored backs nothing);
- has a `merged_out` event, and is of the business date every new line of this order is checked
  on (`prices.days_checked`: an order of another day, or a backdated one, backs nothing);

and only its lines that are not superseded and that the merge voided: a void, as held or as
this push brings it, at or after its first `merged_out` event less
`PushContext.clock_skew_tolerance` (a void well before the merge was not moved; a live line was
not moved either). A copy is created at or after the earliest such merge, less the same
tolerance (a line rung before the merge is no copy of it). One copy per such line: lines the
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

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, SyncFlag

type LineKey = tuple[UUID, Decimal, int, Decimal, tuple[tuple[UUID, UUID, int, int], ...]]


@dataclass(frozen=True, slots=True)
class MergedIn:
    """An order merged into the one being merged, as far as its copies need it."""

    lines: Sequence[OrderLine]
    """Its lines as the server held them before this push."""
    voided: Mapping[UUID, dt.datetime]
    """When each of those lines was voided, as held or as this push brings it."""
    merged_at: dt.datetime
    """Its earliest `merged_out` event (held or pushed)."""
    business_date: dt.date


def _key(line: OrderLine) -> LineKey:
    options = sorted((m.group_id, m.option_id, m.price_delta, m.qty) for m in line.modifiers)
    return (line.menu_item_id, line.qty, line.price, line.tax_rate, tuple(options))


def _source(target: UUID, held: Order, sent: Order | None) -> MergedIn | None:
    if held.id == target or SyncFlag.price_changed in held.flags:
        return None
    if held.closed_at is not None or held.cancelled_at is not None:
        return None
    sent_into = sent.merged_into_order_id if sent is not None else None
    if (held.merged_into_order_id or sent_into) != target or sent_into not in (None, target):
        return None
    events = [*held.events, *(sent.events if sent is not None else ())]
    outs = [e.at for e in events if e.kind is OrderEventKind.merged_out]
    if not outs:
        return None
    voided = {x.id: x.void.at for x in held.lines if x.void is not None}
    for x in sent.lines if sent is not None else ():
        if x.void is not None:
            voided.setdefault(x.id, x.void.at)
    return MergedIn(
        lines=held.lines, voided=voided, merged_at=min(outs), business_date=held.business_date
    )


def sources_of(
    target: UUID, stored: Iterable[Order], pushed: Mapping[UUID, Order]
) -> list[MergedIn]:
    """The orders merged into `target` that may back its copies (see the module), from the
    stored orders `stored` (each as the server held it before this push), with what `pushed`
    brings for the same ids."""
    found = (_source(target, held, pushed.get(held.id)) for held in stored)
    return [x for x in found if x is not None]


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
    available: Counter[LineKey] = Counter()
    counted = [s for s in sources if all(day == s.business_date for day in days)]
    for source in counted:
        for line in source.lines:
            voided = source.voided.get(line.id)
            if line.superseded_by is not None or voided is None:
                continue
            if voided >= source.merged_at - tolerance:
                available[_key(line)] += 1
    if not available:
        return frozenset()
    since = min(s.merged_at for s in counted) - tolerance
    seen = {line.id for line in stored.lines} if stored is not None else set()
    for line in stored.lines if stored is not None else ():
        key = _key(line)
        if available[key] > 0 and line.created_at >= since:
            available[key] -= 1
    copies: set[UUID] = set()
    for line in merged.lines:
        key = _key(line)
        if line.id not in seen and line.created_at >= since and available[key] > 0:
            available[key] -= 1
            copies.add(line.id)
    return frozenset(copies)
