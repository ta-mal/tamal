"""#1658 (proposed, recommended default, waiter loop r20): a "Listo" taken back on Cocina.

A Cocina screen's "Listo" adds a `kitchen_ready` event naming a ticket's lines (TM-1407). "Volver
a cocina" on a ticket of its "Listas" adds a `kitchen_recalled` event naming, by id, the
`kitchen_ready` events it takes back (`data.event_ids`). Events are a union by id (`merge`) and
never rewritten: the "Listo" stays as it was and only stops counting. A line is ready while some
"Listo" that counts and no counted recall names, names it; a later "Listo" is a new event and
counts. Nothing here reads a clock, so any number of devices end the same in any order of arrival.

#1712 (proposed, recommended default, waiter loop r28): a cook marks one dish of a ticket done
(a "Listo" naming only that line) and takes one dish back. A recall with `data.line_ids` takes
back only those lines (canonical spelling) of each "Listo" it names; the rest of that "Listo", and
its `remake_ids`, still count. Without `line_ids` (or with it null) it takes the whole "Listo"
back, as before. A `line_ids` that is not a list, or names no line of the "Listo", takes nothing
back. Two screens each taking a different dish back both stay back: each recall only subtracts.

Which events count is "Listo"'s rule (#1571, #1575, #1580), for the recall too: not one the server
marked `unproven` unless a manager vouched for it, nor one by a person the staff list shows
without `pos.kitchen`; a person the list no longer has (a cook who left) still counts. The
tablet's twin is `apps/app/src/local/kitchenRecall.ts`, held to this by
`vectors/kitchen_recall.json`.
"""

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind
from tamal_pos_core.combo_parts import part_of, parts_of
from tamal_pos_core.event_proofs import counts, vouched_events
from tamal_pos_core.kitchen_moves import LineMove, resolve_moves
from tamal_pos_core.served import line_ids_of

Staff = Mapping[UUID, Collection[Permission]]


def _counts(event: OrderEvent, staff: Staff, vouched: frozenset[UUID]) -> bool:
    """A kitchen "Listo" or recall counts as the screens weigh it (the tablet's `marksReady`)."""
    if not counts(event, vouched):
        return False
    held = staff.get(event.by)
    return held is None or Permission.pos_kitchen in held


def _named(raw: object) -> set[UUID]:
    """The ids a list names, each only in its canonical spelling (as a tablet compares)."""
    if not isinstance(raw, list):
        return set()
    found: set[UUID] = set()
    for each in raw:
        if not isinstance(each, str):
            continue
        try:
            target = UUID(each)
        except ValueError:
            continue
        if str(target) == each:
            found.add(target)
    return found


@dataclass(frozen=True)
class _TakenBack:
    """What counted recalls take back: whole "Listo" events, and lines of others (#1712)."""

    whole: frozenset[UUID]
    lines: Mapping[UUID, frozenset[UUID]]


def _taken_back(order: Order, staff: Staff, vouched: frozenset[UUID]) -> _TakenBack:
    # A dish recall keeps, per counted "Listo" it names, only the lines that "Listo" names: the
    # work stays in step with the order's real events and lines, however long the lists pushed.
    ready = {
        event.id: _named(event.data.get("line_ids"))
        for event in order.events
        if event.kind is OrderEventKind.kitchen_ready and _counts(event, staff, vouched)
    }
    whole: set[UUID] = set()
    lines: dict[UUID, set[UUID]] = {}
    for event in order.events:
        if event.kind is not OrderEventKind.kitchen_recalled or not _counts(event, staff, vouched):
            continue
        named = _named(event.data.get("event_ids"))
        only = event.data.get("line_ids")
        if only is None:
            whole |= named
            continue
        dishes = _named(only)
        for target in named:
            own = ready.get(target)
            taken = own & dishes if own is not None else set()
            if taken:
                lines.setdefault(target, set()).update(taken)
    return _TakenBack(frozenset(whole), {k: frozenset(v) for k, v in lines.items()})


def recalled_ready_events(order: Order, *, staff: Staff) -> frozenset[UUID]:
    """The counted `kitchen_ready` events of the order a counted `kitchen_recalled` takes back
    whole (#1712: one that names `line_ids` takes back only those lines, not the event). Pass the
    current staff list, the one the tablets get."""
    vouched = vouched_events(order)
    ready = {
        event.id
        for event in order.events
        if event.kind is OrderEventKind.kitchen_ready and _counts(event, staff, vouched)
    }
    return frozenset(ready & _taken_back(order, staff, vouched).whole)


def _moves(
    order: Order, staff: Staff, vouched: frozenset[UUID], taken: _TakenBack
) -> dict[UUID, LineMove]:
    """#1811: where each moved dish is, from the counted "Listo" events not taken back whole."""
    ready = [
        (event, frozenset(_named(event.data.get("line_ids")) - taken.lines.get(event.id, set())))
        for event in order.events
        if event.kind is OrderEventKind.kitchen_ready
        and event.id not in taken.whole
        and _counts(event, staff, vouched)
    ]
    return resolve_moves(order, staff, vouched, ready)


def line_stations(order: Order, *, staff: Staff) -> Mapping[UUID, LineMove]:
    """#1811: each dish moved with "Pasar a…" (a counted `kitchen_moved`) and the station it is at
    now; a dish not here is where it was sent (`kitchen_moves`). Pass the current staff list."""
    vouched = vouched_events(order)
    return _moves(order, staff, vouched, _taken_back(order, staff, vouched))


def kitchen_ready_parts(
    order: Order, *, staff: Staff, canonical: bool = False
) -> frozenset[tuple[UUID, UUID | None]]:
    """#1725: the parts of lines (line id, part) some counted `kitchen_ready` names that no counted
    recall took back. The part is the one the "Listo"'s station is about (`combo_parts.part_of`):
    `None`, the line's own part, for a line with no option at another station, or for a line id
    the order does not have. #1811: a dish moved to another station is ready only by a "Listo"
    of the station it is at now."""
    vouched = vouched_events(order)
    taken = _taken_back(order, staff, vouched)
    moved = _moves(order, staff, vouched, taken)
    lines = {line.id: line for line in order.lines}
    found: set[tuple[UUID, UUID | None]] = set()
    for event in order.events:
        if event.kind is not OrderEventKind.kitchen_ready or event.id in taken.whole:
            continue
        if _counts(event, staff, vouched):
            raw = event.data.get("line_ids")
            named = _named(raw) if canonical else set(line_ids_of(raw))
            station = event.data.get("station_id")
            for line_id in named - taken.lines.get(event.id, frozenset()):
                move = moved.get(line_id)
                if move is not None and station != str(move.station_id):
                    continue
                line = lines.get(line_id)
                found.add((line_id, None if line is None else part_of(line, station)))
    return frozenset(found)


def kitchen_ready_lines(order: Order, *, staff: Staff, canonical: bool = False) -> frozenset[UUID]:
    """The lines some counted `kitchen_ready` names that no counted recall took back (#1712: the
    whole event, or that line of it). With `canonical` (#1673), a line counts only when named in
    its canonical spelling, as the tablet compares the string. A dish recall only ever takes back
    a line in its canonical spelling, so without `canonical` a line a "Listo" names in another
    spelling stays ready (the tablet never counts such a line). #1725: a line with parts at other
    stations (a combo's drink at Barra) is ready once every part of it is."""
    done: dict[UUID, set[UUID | None]] = {}
    for line_id, part in kitchen_ready_parts(order, staff=staff, canonical=canonical):
        done.setdefault(line_id, set()).add(part)
    lines = {line.id: line for line in order.lines}
    return frozenset(
        line_id
        for line_id, parts in done.items()
        if line_id not in lines or parts_of(lines[line_id]) <= parts
    )


def kitchen_ready_remakes(order: Order, *, staff: Staff) -> frozenset[UUID]:
    """#1597, #1673: the remakes (`line_remade` event ids) some counted `kitchen_ready` names in
    `remake_ids` that no counted recall took back whole (#1712: a recall of some lines never takes
    a REHACER back): their REHACER ticket was marked Listo. Only the canonical spelling counts, as
    the tablet compares the string."""
    vouched = vouched_events(order)
    recalled = _taken_back(order, staff, vouched).whole
    found: set[UUID] = set()
    for event in order.events:
        if event.kind is not OrderEventKind.kitchen_ready or event.id in recalled:
            continue
        if _counts(event, staff, vouched):
            found |= _named(event.data.get("remake_ids"))
    return frozenset(found)
