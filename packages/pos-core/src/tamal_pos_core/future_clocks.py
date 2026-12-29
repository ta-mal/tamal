"""TM-2153 (proposed, recommended default, waiter loop r131): a tablet whose clock runs fast.

A fact with its own clock in `changed_at` takes the value with the later clock (section 5.1
rule 1). A tablet whose clock runs hours ahead would win every such comparison until the real
clock caught up: a right tablet's later change of the table, the waiter, the note, a discount,
the check of a dish or a hold would lose to it, and keep losing each time the fast tablet pushes
its whole order again.

So a clock the push stamped in the future (past the server's clock when the push arrives by more
than the clock skew tolerance) is never believed:

- when the server already holds a clock for that fact (on the order, or on the same line), the
  pushed change does not stand: the fact keeps the stored value and clock;
- when it holds none (a new order, a new line, a fact never changed), the change stands and its
  clock is held at the server's clock when the push arrived.

So the server never stores a clock past its own, and a right tablet's later change wins in any
order of arrival. The document is flagged `clock_skew` as before (its push or its stamps are
off). A fast tablet that changes a fact the server already holds a clock for, before its own
clock is corrected, loses that change: the tablet's own clock cannot tell which came first. A
tablet that knows its gap stamps on the server's clock (the app's `stampNow`), so this only
catches what it made before it knew.
"""

import datetime as dt
from collections.abc import Mapping

from tamal_contracts.pos import LineChangedAt, Order, OrderChangedAt, OrderLine
from tamal_pos_core.context import PushContext
from tamal_pos_core.flags import clock_is_off

type Facts = Mapping[str, tuple[str, ...]]
"""A clock's name in `changed_at`, and the fields it covers."""


def filed_at(opened_at: dt.datetime, stamped: dt.datetime, ctx: PushContext) -> dt.datetime:
    """The instant whose business day a new order or shift is filed on: its `opened_at`, or the
    server's clock when the push arrives if the device's clock is off (its push's `sent_at`, its
    `updated_at` or its `opened_at` past the clock skew tolerance: `clock_skew`). A wrong clock
    would file a sale on another day, missing from that day's sales and corte; on the day it
    reaches the server it counts where the manager looks for it. Decided once, at creation, like
    the rest of the header: `opened_at` is stored as the device sent it, and the flag stays."""
    if ctx.received_at is not None and (clock_is_off(ctx, stamped) or clock_is_off(ctx, opened_at)):
        return ctx.received_at
    return opened_at


def _held(
    stored: Order | OrderLine | None,
    clocks: OrderChangedAt | LineChangedAt,
    facts: Facts,
    received_at: dt.datetime,
    limit: dt.datetime,
) -> tuple[dict[str, object], dict[str, dt.datetime | None]]:
    """The field values and clocks to put on a pushed order or line whose clocks are `clocks`,
    for those past `limit`; `stored` is the server's copy (None: it has none)."""
    values: dict[str, object] = {}
    held: dict[str, dt.datetime | None] = {}
    old_clocks = None if stored is None else stored.changed_at
    for name, fields in facts.items():
        at: dt.datetime | None = getattr(clocks, name)
        if at is None or at <= limit:
            continue
        kept: dt.datetime | None = None if old_clocks is None else getattr(old_clocks, name)
        if stored is not None and kept is not None:
            values.update({field: getattr(stored, field) for field in fields})
            held[name] = kept
        else:
            held[name] = received_at
    return values, held


def future_clocks_held(
    stored: Order | None,
    pushed: Order,
    ctx: PushContext,
    *,
    order_facts: Facts,
    line_facts: Facts,
) -> Order:
    """`pushed` with every clock of `changed_at` past the server's clock (plus the tolerance)
    either dropped for the stored fact or held at the server's clock (see the module). The split
    (`split_mode` and the checks' `in_split` and `seq`) follows the same rule: against a stored
    split clock the pushed split loses its clock, so the stored split stands whole. Unchanged
    when the server's clock is unknown."""
    if ctx.received_at is None:
        return pushed
    now = ctx.received_at
    limit = now + ctx.clock_skew_tolerance
    split_facts: Facts = {**order_facts, "split": ("split_mode",)}
    values, clocks = _held(stored, pushed.changed_at, split_facts, now, limit)
    lines: list[OrderLine] = []
    held_lines = {x.id: x for x in stored.lines} if stored is not None else {}
    for line in pushed.lines:
        line_values, line_clocks = _held(
            held_lines.get(line.id), line.changed_at, line_facts, now, limit
        )
        if line_clocks:
            changed_at = line.changed_at.model_copy(update=line_clocks)
            line = line.model_copy(update={**line_values, "changed_at": changed_at})
        lines.append(line)
    if not clocks and lines == pushed.lines:
        return pushed
    update: dict[str, object] = {**values, "lines": lines}
    if clocks:
        if stored is not None and "split" in clocks and clocks["split"] == stored.changed_at.split:
            # The stored split stands whole (its checks' `in_split` and `seq` too): a pushed split
            # with no clock never beats one with a clock, while at equal clocks the merge would
            # compare the checks.
            clocks["split"] = None
        update["changed_at"] = pushed.changed_at.model_copy(update=clocks)
    return pushed.model_copy(update=update)
