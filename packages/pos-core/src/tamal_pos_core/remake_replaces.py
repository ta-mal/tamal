"""#1673 (proposed, recommended default, waiter loop r22, design addition to 08 section 5.6): a
"Rehacer" on a dish still open in Cocina replaces its ticket instead of adding a second one.

A remake (`line_remade`, #1597) names its dish (`data.line_id`) and, when the tablet that made it
saw a REHACER of that dish already, that earlier remake (`data.replaces`, its event id in the
canonical spelling). It replaces:

- its dish's first ticket, when it names no earlier remake, while no "Listo" that counts names the
  dish (`kitchen_ready_lines`: not one the server marked `unproven` unless vouched, nor one by a
  person the staff list shows without `pos.kitchen`, nor one "Volver a cocina" took back);
- the earlier remake it names (a remake of the same dish of the order, not itself, and not one
  whose own pointers lead back to it), while no such "Listo" names that remake in `remake_ids`.

#1685: a dish or REHACER that went to the table counts as finished like one marked "Listo" (a bar's
drinks are served with no "Listo"): a counted `served` (not marked `unproven` unless vouched) names
the REHACER it served in `remake_ids` and the first ticket of each dish in `line_ids` it names no
remake of. So a Rehacer of a dish already served is a REHACER of its own.

Only a remake that counts replaces (not one the server marked `unproven`, unless a manager vouched
for it); one that does not still has its own REHACER ticket, as before. A pointer that names
nothing valid replaces nothing: both tickets stay, the safe side (the cook makes both).

Nothing is rewritten: the first ticket and the earlier remake stay as they were and only stop
being cooked. Which one wins rests on which facts exist, never on a clock: a "Listo" that names
the dish was tapped on a Cocina that had not seen the remake (a screen that has seen it no longer
offers the replaced dish to mark), so the dish was cooked first and the remake is a dish of its
own. Facts are a union by id, so any number of devices end the same in any order of arrival.
The corte counts every remake once either way (`remakes.remake_totals`). The tablet's twin is
`apps/app/src/local/remakeReplaces.ts`, held to this by `vectors/remake_replaces.json`.

The screens add a guard this rule does not hold (`replacementsAt` in the tablet's `kitchenDocs.ts`):
a remake strikes a dish or a REHACER only on the same station, sent inside Cocina's 12-hour window.
Nothing on the server reads this rule yet; a server reader must apply the same guard.
"""

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderLine
from tamal_pos_core.combo_parts import part_stations
from tamal_pos_core.event_proofs import counts, vouched_events
from tamal_pos_core.kitchen_recall import kitchen_ready_lines, kitchen_ready_remakes
from tamal_pos_core.remakes import remade_line

Staff = Mapping[UUID, Collection[Permission]]


@dataclass(frozen=True)
class Replacements:
    """What the remakes of one order replace."""

    first_tickets: frozenset[UUID]
    """The dishes (line ids) whose first ticket a remake replaced: struck, not to be cooked."""
    remakes: frozenset[UUID]
    """The remakes (event ids) a later remake replaced: their REHACER is struck too."""
    replacing: frozenset[UUID]
    """The remakes that replace a ticket: their REHACER says so ("REEMPLAZA al anterior")."""
    ready: frozenset[UUID]
    """The dishes of `first_tickets` whose every REHACER still standing was marked Listo: ready,
    as the floor's tile reads it (their first ticket's "Listo" never names them)."""


def _canonical(raw: object) -> UUID | None:
    """An event id only in its canonical spelling (lowercase, hyphens), as a tablet compares it."""
    if not isinstance(raw, str):
        return None
    try:
        found = UUID(raw)
    except ValueError:
        return None
    return found if str(found) == raw else None


def _canonical_ids(raw: object) -> set[UUID]:
    """The ids a list names, each only in its canonical spelling; anything else is skipped."""
    if not isinstance(raw, list):
        return set()
    return {found for each in raw if (found := _canonical(each)) is not None}


def _served(
    order: Order, lines: Mapping[UUID, UUID], vouched: frozenset[UUID]
) -> tuple[set[UUID], set[UUID]]:
    """#1685: what counted `served` events finished, as a counted "Listo" does: the dishes whose
    first ticket went to the table, and the remakes whose REHACER did. A `served` names its remakes
    in `remake_ids` (the tablet names the REHACER still standing of a replaced dish it serves); a
    dish it names in `line_ids` counts as its first ticket served only when it names no remake of
    that dish, so serving a REHACER never brings back the ticket it replaced."""
    first: set[UUID] = set()
    remakes: set[UUID] = set()
    for event in order.events:
        if event.kind is not OrderEventKind.served or not counts(event, vouched):
            continue
        named = _canonical_ids(event.data.get("remake_ids"))
        remakes |= named
        of_remakes = {lines[remake] for remake in named if remake in lines}
        first |= _canonical_ids(event.data.get("line_ids")) - of_remakes
    return first, remakes


_FIRST = "first"


def _targets(order: Order, remakes: Mapping[UUID, OrderEvent]) -> dict[UUID, UUID | str | None]:
    """Each remake's target: `_FIRST` (its dish's first ticket), an earlier remake's id, or None
    (its pointer names no other remake of the same dish of this order)."""
    found: dict[UUID, UUID | str | None] = {}
    for remake_id, event in remakes.items():
        if "replaces" not in event.data or event.data["replaces"] is None:
            found[remake_id] = _FIRST
            continue
        named = _canonical(event.data["replaces"])
        other = remakes.get(named) if named is not None else None
        line = remade_line(order, event)
        same = other is not None and line is not None and remade_line(order, other) == line
        found[remake_id] = named if same and named != remake_id else None
    return found


def _on_loops(targets: Mapping[UUID, UUID | str | None]) -> set[UUID]:
    """The remakes on a loop of pointers (a modified tablet): following the pointers from one
    comes back to it. Each remake has at most one pointer, so one walk per remake, each visited
    once."""
    done: set[UUID] = set()
    loops: set[UUID] = set()
    for start in targets:
        path: list[UUID] = []
        on_path: set[UUID] = set()
        step: UUID | None = start
        while step is not None and step not in done and step not in on_path:
            path.append(step)
            on_path.add(step)
            following = targets.get(step)
            step = following if isinstance(following, UUID) else None
        if step is not None and step in on_path:
            loops.update(path[path.index(step) :])
        done.update(path)
    return loops


# TODO: #1682 the screens' station and 12-hour guard here too, before the corte reads this rule.
def replacements(order: Order, *, staff: Staff) -> Replacements:
    """What the remakes of `order` replace. Pass the current staff list, the one the tablets get."""
    lines: dict[UUID, UUID] = {}
    remade: dict[UUID, OrderLine] = {}
    remakes: dict[UUID, OrderEvent] = {}
    for event in order.events:
        line = remade_line(order, event)
        if line is not None and line.sent_at is not None:
            remakes[event.id] = event
            lines[event.id] = line.id
            remade[event.id] = line
    targets = _targets(order, remakes)
    loops = _on_loops(targets)
    vouched = vouched_events(order)
    ready_lines = kitchen_ready_lines(order, staff=staff, canonical=True)
    ready_remakes = kitchen_ready_remakes(order, staff=staff)
    # #1685: a dish or REHACER that went to the table is done, Listo or not (a bar's drinks).
    served_lines, served_remakes = _served(order, lines, vouched)
    done_lines = ready_lines | served_lines
    done_remakes = ready_remakes | served_remakes
    first: set[UUID] = set()
    replaced: set[UUID] = set()
    replacing: set[UUID] = set()
    for remake_id, event in remakes.items():
        target = targets[remake_id]
        # TODO: #1681 a remake by someone the staff list shows without pos.sell replaces nothing.
        if not counts(event, vouched) or target is None or remake_id in loops:
            continue
        # #1725: a remake of one part of a combo (the drink at Barra) replaces nothing: its
        # REHACER is a ticket of its own at that part's station, the safe side.
        # TODO: #1725 follow-up: replace the open ticket of that part only.
        if part_stations(remade[remake_id]):
            continue
        if target == _FIRST:
            if lines[remake_id] not in done_lines:
                first.add(lines[remake_id])
                replacing.add(remake_id)
        elif isinstance(target, UUID) and target not in done_remakes:
            replaced.add(target)
            replacing.add(remake_id)
    # A dish whose first ticket was replaced is ready once every REHACER of it still standing
    # (not replaced itself) was marked Listo: what the floor's tile reads for that dish.
    standing: dict[UUID, bool] = {}
    for remake_id, line_id in lines.items():
        if line_id in first and remake_id not in replaced:
            standing[line_id] = standing.get(line_id, True) and remake_id in ready_remakes
    ready = frozenset(line_id for line_id, done in standing.items() if done)
    return Replacements(frozenset(first), frozenset(replaced), frozenset(replacing), ready)
