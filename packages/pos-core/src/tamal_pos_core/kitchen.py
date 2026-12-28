"""#1837 (proposed, recommended default "ultima-llamada"): the kitchen's last call and its close
(contract section 5.15, `tamal_contracts.kitchen`).

The kitchen mark of a location is one changeable fact with its own clock (`changed_at`), like a
dish's sold-out mark (`availability`): the latest clock stands; at an equal clock "closed" beats
"last call" beats "open", then the greater person (`by`, as text; none is the empty text), then
the fewer minutes, so the order of marks is total and any number of devices in any order of
arrival end the same. The database (`app.pos_set_kitchen_state`) applies the same rule; the shared
vectors (`packages/api-contracts/vectors/kitchen_state.json`) hold the server, the mock, the
database and the tablet (`kitchenClose.ts`) to it.

Nothing is written at the closing time: every reader asks `kitchen_status` with the server's clock
(a tablet, its estimate of it). A last call reads closed from its `closes_at` on; every mark ends
by itself at `ends_at`, the start of the location's next business day (`kitchen_ends_at`, the
boundary the corte and an agotado "Por hoy" use).

The push (`kitchen_closed_sent`): a line that goes to a kitchen station and that the server first
learns was sent while the kitchen reads closed by the server's clock as the push arrives flags the
order, never refused, whatever the tablet's clock says; unless a counted `kitchen_closed_allowed`
event of the order names it. A line that goes only to bar stations still goes.
"""

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.catalog import StationKind
from tamal_contracts.kitchen import KitchenState, last_call_closes_at
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderLine
from tamal_pos_core.availability import sold_out_ends_at

_RANK = {KitchenState.open: 0, KitchenState.last_call: 1, KitchenState.closed: 2}


@dataclass(frozen=True, slots=True)
class KitchenMark:
    """One mark of a location's kitchen. `minutes` only for a last call."""

    state: KitchenState
    changed_at: dt.datetime
    minutes: int | None = None
    by: UUID | None = None


def _order(mark: KitchenMark) -> tuple[dt.datetime, int, str, int]:
    """Where a mark sorts: its clock, its state, its person, then the fewer minutes last."""
    return (
        mark.changed_at,
        _RANK[mark.state],
        "" if mark.by is None else str(mark.by),
        -(mark.minutes or 0),
    )


def kitchen_mark_stands(held: KitchenMark | None, incoming: KitchenMark) -> bool:
    """Whether `incoming` becomes the mark that stands over `held` (None: none yet). The same mark
    sent twice stands again (and changes nothing)."""
    return held is None or _order(incoming) >= _order(held)


def settle_kitchen(held: KitchenMark | None, marks: Iterable[KitchenMark]) -> KitchenMark | None:
    """The mark that stands after `marks` arrive in this order over `held`."""
    standing = held
    for mark in marks:
        if kitchen_mark_stands(standing, mark):
            standing = mark
    return standing


def closes_at(mark: KitchenMark | None) -> dt.datetime | None:
    """When the mark closes the kitchen: a last call's clock plus its minutes, a close's clock;
    None when open."""
    if mark is None or mark.state is KitchenState.open:
        return None
    if mark.state is KitchenState.last_call:
        return last_call_closes_at(mark.changed_at, mark.minutes or 0)
    return mark.changed_at


def kitchen_ends_at(changed_at: dt.datetime, timezone: str, cutoff: dt.time) -> dt.datetime:
    """When a mark stamped `changed_at` ends by itself: the start of the location's next business
    day, as an agotado "Por hoy" (`availability.sold_out_ends_at`)."""
    return sold_out_ends_at(changed_at, timezone, cutoff)


def kitchen_status(
    mark: KitchenMark | None, ends_at: dt.datetime | None, now: dt.datetime
) -> tuple[KitchenState, dt.datetime | None]:
    """What holds at `now` (the server's clock) when `mark` stands and ends at `ends_at` (None:
    never): the state and when the kitchen closes (None when open)."""
    if mark is None or mark.state is KitchenState.open or (ends_at is not None and now >= ends_at):
        return KitchenState.open, None
    closing = closes_at(mark)
    assert closing is not None
    if mark.state is KitchenState.last_call and now < closing:
        return KitchenState.last_call, closing
    return KitchenState.closed, closing


def needs_manager_pin(status: KitchenState, kinds: Iterable[StationKind | None]) -> bool:
    """Whether sending a dish needs a manager's PIN while the kitchen reads `status`, given the
    kinds of the stations it goes to (its own and its parts'; None: a station nobody knows, or
    none, which counts as a kitchen). Only a closed kitchen asks, and only for a dish that goes to
    some station other than a bar."""
    if status is not KitchenState.closed:
        return False
    named = list(kinds)
    return not named or any(kind is not StationKind.bar for kind in named)


def line_station_kinds(
    line: OrderLine, station_kinds: Mapping[UUID, StationKind]
) -> list[StationKind | None]:
    """The kinds of the stations a line goes to: its own (None when it has none or the station is
    unknown) and each part's that names another (`LineModifier.station_id`, #1725)."""
    # TODO: #1873 take the station from the menu, not as the tablet sent it.
    kinds: list[StationKind | None] = [
        None if line.station_id is None else station_kinds.get(line.station_id)
    ]
    kinds += [station_kinds.get(m.station_id) for m in line.modifiers if m.station_id is not None]
    return kinds


def allowance_line_ids(event: OrderEvent) -> tuple[UUID, ...] | None:
    """The dishes a `kitchen_closed_allowed` event names (`data.line_ids`), in its order, as its
    proof signs them (`pin.kitchen_allowed_authorization_message`). None, so nothing through and
    the proof unchecked, when it is not a non-empty list of ids each in its canonical text (lower
    case, with hyphens): the tablet (`kitchenAllowed.ts`) reads only that form too, so the two
    never disagree on which dish an allowance names."""
    named = event.data.get("line_ids")
    if not isinstance(named, list) or not named:
        return None
    ids: list[UUID] = []
    for raw in named:
        if not isinstance(raw, str):
            return None
        try:
            parsed = UUID(raw)
        except ValueError:
            return None
        if str(parsed) != raw:
            return None
        ids.append(parsed)
    return tuple(ids)


def allowed_lines(order: Order) -> frozenset[UUID]:
    """The lines the order's counted `kitchen_closed_allowed` events let through: those the server
    did not mark `unproven` (a proof that does not check, or a manager without `pos.sold_out`,
    `event_proofs`). A `line_ids` that `allowance_line_ids` does not read lets nothing through."""
    lines: set[UUID] = set()
    for event in order.events:
        if event.kind is not OrderEventKind.kitchen_closed_allowed or event.unproven:
            continue
        lines.update(allowance_line_ids(event) or ())
    return frozenset(lines)


def kitchen_closed_sent(
    stored: Order | None,
    merged: Order,
    *,
    closed: bool,
    station_kinds: Mapping[UUID, StationKind],
    allowed: Collection[UUID] = frozenset(),
) -> bool:
    """A line of `merged` the server did not hold as sent (new, or stored unsent) is sent while
    the kitchen reads `closed` by the server's clock as the push arrives, goes to a kitchen
    station and is not in `allowed`. The line's own `sent_at` (the tablet's clock) is never read:
    an offline dish sent before the close that arrives after it is flagged too. A void of the line
    changes nothing (the kitchen got the ticket either way)."""
    if not closed:
        return False
    held = set() if stored is None else {x.id for x in stored.lines if x.sent_at is not None}
    status = KitchenState.closed
    return any(
        line.sent_at is not None
        and line.id not in held
        and line.id not in allowed
        and needs_manager_pin(status, line_station_kinds(line, station_kinds))
        for line in merged.lines
    )
