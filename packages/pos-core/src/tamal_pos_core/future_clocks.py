"""TM-2153 (proposed, recommended default, waiter loop r131): a tablet whose clock is far off.

A fact with its own clock in `changed_at` takes the value with the later clock (section 5.1
rule 1). A tablet whose clock runs hours ahead would win every such comparison until the real
clock caught up: a right tablet's later change of the table, the waiter, the note, a discount,
the check of a dish or a hold would lose to it, and keep losing each time the fast tablet pushes
its whole order again.

So a clock the push stamped in the future (past the server's clock when the push arrives by more
than the clock skew tolerance) is never stored as it came:

- when the push's own clock is off too (its `sent_at` is ahead of the server's by more than the
  tolerance), the clock is moved back by that gap: the instant the fact happened, on the
  server's clock, as well as the push can tell (a wrong date is the same gap on every stamp);
- otherwise (the tablet's clock was put right since, so the push cannot say when it happened),
  or when the moved clock is still in the future: when the server holds a clock for that fact
  with another value, the stored value stands; when it holds none, the change stands with its
  clock held at the server's clock when the push arrived;
- a fact whose value the server already holds keeps the stored clock: a fast tablet that pushes
  its order again moves nothing (`unchanged`), whatever the travel time of each push.

So the server never stores a clock past its own, a right tablet's later change wins over a fast
tablet's earlier one in any order of arrival, and the fast tablet's own changes keep their
order among themselves. The document is flagged `clock_skew` as before. A clock that is behind
cannot be told from an old fact another tablet made, so it is left as it came. A tablet that
knows its gap stamps on the server's clock (the app's `stampNow`), so this only catches what it
made before it knew.
"""

import datetime as dt
from collections.abc import Callable, Mapping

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


def _split_of(side: Order | OrderLine) -> object:
    """What the split clock covers: the mode and which checks are in it, in order."""
    assert isinstance(side, Order)
    members = sorted((check.seq, str(check.id)) for check in side.checks if check.in_split)
    return [side.split_mode.value, members]


def _moved(
    stored: Order | OrderLine | None,
    pushed: Order | OrderLine,
    facts: Mapping[str, Callable[[Order | OrderLine], object]],
    move: Callable[[dt.datetime], dt.datetime | None],
    now: dt.datetime,
    limit: dt.datetime,
) -> dict[str, dt.datetime | None]:
    """The clocks of `pushed` past `limit`, each moved (see the module). None: the pushed
    change cannot be placed in time and the stored value stands (a clock never written loses)."""
    clocks: OrderChangedAt | LineChangedAt = pushed.changed_at
    old_clocks = None if stored is None else stored.changed_at
    out: dict[str, dt.datetime | None] = {}
    for name, value_of in facts.items():
        at: dt.datetime | None = getattr(clocks, name)
        if at is None or at <= limit:
            continue
        kept: dt.datetime | None = None if old_clocks is None else getattr(old_clocks, name)
        if stored is not None and kept is not None and value_of(stored) == value_of(pushed):
            out[name] = kept  # nothing new: the stored clock stands
            continue
        moved = move(at)
        if moved is not None:
            out[name] = moved
        else:
            out[name] = None if kept is not None else now
    return out


_PLACED = ("seat", "check_id", "share_check_ids")


def _placement_held(
    stored: OrderLine | None, line: OrderLine, clocks: Mapping[str, dt.datetime | None]
) -> OrderLine:
    """TM-2295 (skeptic round 5): a dish's seat and its check are one placement. When the stored
    value of either stands (its future clock could not be placed), the stored seat, check and
    shares stand with their clocks, so the dish never sits on one seat billed to another's
    check."""
    held = any(name in clocks and clocks[name] is None for name in ("seat", "check"))
    if stored is None or not held:
        return line
    changed_at = line.changed_at.model_copy(
        update={"seat": stored.changed_at.seat, "check": stored.changed_at.check}
    )
    placed = {field: getattr(stored, field) for field in _PLACED}
    return line.model_copy(update={**placed, "changed_at": changed_at})


def _fields_of(fields: tuple[str, ...]) -> Callable[[Order | OrderLine], object]:
    def value_of(side: Order | OrderLine) -> object:
        return tuple(getattr(side, f) for f in fields)

    return value_of


def _values(facts: Facts) -> dict[str, Callable[[Order | OrderLine], object]]:
    return {name: _fields_of(fields) for name, fields in facts.items()}


def future_clocks_held(
    stored: Order | None,
    pushed: Order,
    ctx: PushContext,
    *,
    order_facts: Facts,
    line_facts: Facts,
) -> Order:
    """`pushed` with every clock of `changed_at` past the server's clock (plus the tolerance)
    moved back by the push's own gap, or held at the server's clock (see the module), the split
    included. Unchanged when the server's clock is unknown."""
    if ctx.received_at is None:
        return pushed
    now, tolerance = ctx.received_at, ctx.clock_skew_tolerance
    limit = now + tolerance
    gap = None if ctx.sent_at is None else ctx.sent_at - now

    def move(at: dt.datetime) -> dt.datetime | None:
        """Back by the push's own gap; None when that does not bring it to the present."""
        back = at - gap if gap is not None and gap > tolerance else at
        return back if back <= limit else None

    order_values = {**_values(order_facts), "split": _split_of}
    clocks = _moved(stored, pushed, order_values, move, now, limit)
    line_values = _values(line_facts)
    held_lines = {x.id: x for x in stored.lines} if stored is not None else {}
    lines: list[OrderLine] = []
    for line in pushed.lines:
        held_line = held_lines.get(line.id)
        line_clocks = _moved(held_line, line, line_values, move, now, limit)
        if line_clocks:
            changed_at = line.changed_at.model_copy(update=line_clocks)
            line = line.model_copy(update={"changed_at": changed_at})
            line = _placement_held(held_line, line, line_clocks)
        lines.append(line)
    if not clocks and lines == pushed.lines:
        return pushed
    update: dict[str, object] = {"lines": lines}
    if clocks:
        update["changed_at"] = pushed.changed_at.model_copy(update=clocks)
    return pushed.model_copy(update=update)
