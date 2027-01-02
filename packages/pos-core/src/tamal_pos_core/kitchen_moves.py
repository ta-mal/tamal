"""#1811 (proposed, recommended default "pasar-a-estacion", waiter loop r47): a dish moved to
another station from Cocina ("Pasar a Barra").

A drink whose menu slip said Cocina reaches the kitchen screen. The cook moves it: a
`kitchen_moved` event, `data` `{line_id, from_station_id, to_station_id}` (canonical ids). Events
are a union by id and never rewritten; the line keeps its `station_id`, `sent_at` and note.

Where a dish is (a changeable fact with its own clock): the `to_station_id` of its latest move
that counts, by `at` to the millisecond, the higher event id breaking a tie; a dish never moved is
where it was sent. A move counts when:

- it counts by "Listo"'s rule (#1571, #1575, #1580): not one the server marked `unproven` unless a
  manager vouched for it, nor one by a person the staff list shows without `pos.kitchen`;
- its `line_id` and `to_station_id` are canonical, the line is on the order, was sent and has no
  part at another station (#1725: a combo's parts stay where their options send them);
- the dish was not ready where it was at the move's instant: no counted, not recalled
  `kitchen_ready` naming it (canonical spelling) dated at or before the move, of the station it
  was at (any station while it was never moved, as "Listo" reads an unmoved dish). A cook cannot
  move a dish already done, and a screen that did not see the "Listo" cannot either.

Once a dish moved, only a "Listo" of the station it is at marks it ready (`kitchen_recall`): a
"Listo" of the old station's ticket from a screen that did not see the move leaves it on the new
station's screen. "Deshacer" is a move back, a new fact.

Nothing here reads the order of arrival, so any number of devices end the same. The tablet's twin
is `apps/app/src/local/kitchenMoves.ts`, held to this by
`packages/api-contracts/vectors/kitchen_moves.json`.
"""

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind
from tamal_pos_core.combo_parts import part_stations
from tamal_pos_core.event_proofs import counts

Staff = Mapping[UUID, Collection[Permission]]

_EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
_MS = dt.timedelta(milliseconds=1)


@dataclass(frozen=True)
class LineMove:
    """Where a moved dish is, and the move that put it there."""

    station_id: UUID
    from_station_id: UUID | None
    event_id: UUID
    at: dt.datetime


def canonical(raw: object) -> UUID | None:
    """The id a value names, only in its canonical spelling (as a tablet compares the string)."""
    if not isinstance(raw, str):
        return None
    try:
        found = UUID(raw)
    except ValueError:
        return None
    return found if str(found) == raw else None


def millis(at: dt.datetime) -> int:
    """An instant in whole milliseconds, as a tablet's `Date.parse` reads it."""
    return (at - _EPOCH) // _MS


def counted_move(event: OrderEvent, staff: Staff, vouched: frozenset[UUID]) -> bool:
    """A move counts by "Listo"'s rule (the tablet's `marksReady`)."""
    if event.kind is not OrderEventKind.kitchen_moved or not counts(event, vouched):
        return False
    held = staff.get(event.by)
    return held is None or Permission.pos_kitchen in held


def _ready_at(
    ready: Iterable[tuple[OrderEvent, frozenset[UUID]]],
    line_id: UUID,
    when: int,
    station: UUID | None,
) -> bool:
    """A counted "Listo" marks the dish at or before `when`, at `station` (None: any)."""
    for event, lines in ready:
        if line_id not in lines or millis(event.at) > when:
            continue
        if station is None or event.data.get("station_id") == str(station):
            return True
    return False


def resolve_moves(
    order: Order,
    staff: Staff,
    vouched: frozenset[UUID],
    ready: Iterable[tuple[OrderEvent, frozenset[UUID]]],
) -> dict[UUID, LineMove]:
    """Each moved dish's place. `ready`: the counted `kitchen_ready` events not taken back whole,
    each with the lines (canonical spelling) it still marks, recalls of some dishes applied."""
    ready = list(ready)
    lines = {line.id: line for line in order.lines}
    candidates: list[tuple[int, str, OrderEvent, UUID, UUID]] = []
    for event in order.events:
        if not counted_move(event, staff, vouched):
            continue
        line_id = canonical(event.data.get("line_id"))
        to = canonical(event.data.get("to_station_id"))
        if line_id is None or to is None:
            continue
        line = lines.get(line_id)
        if line is None or line.sent_at is None or part_stations(line):
            continue
        candidates.append((millis(event.at), str(event.id), event, line_id, to))
    candidates.sort(key=lambda c: (c[0], c[1]))
    moved: dict[UUID, LineMove] = {}
    for when, _, event, line_id, to in candidates:
        current = moved.get(line_id)
        here = lines[line_id].station_id if current is None else current.station_id
        if to == here:
            continue
        if _ready_at(ready, line_id, when, None if current is None else current.station_id):
            continue
        moved[line_id] = LineMove(
            station_id=to,
            from_station_id=canonical(event.data.get("from_station_id")),
            event_id=event.id,
            at=event.at,
        )
    return moved
