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
"""

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderEvent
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


def _canonical(raw: object) -> UUID | None:
    """An event id only in its canonical spelling (lowercase, hyphens), as a tablet compares it."""
    if not isinstance(raw, str):
        return None
    try:
        found = UUID(raw)
    except ValueError:
        return None
    return found if str(found) == raw else None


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


def _loops_back(start: UUID, targets: Mapping[UUID, UUID | str | None]) -> bool:
    """Following the pointers from `start`'s target comes back to `start` (a modified tablet)."""
    seen: set[UUID] = set()
    step = targets.get(start)
    while isinstance(step, UUID) and step not in seen:
        if step == start:
            return True
        seen.add(step)
        step = targets.get(step)
    return False


def replacements(order: Order, *, staff: Staff) -> Replacements:
    """What the remakes of `order` replace. Pass the current staff list, the one the tablets get."""
    remakes = {
        event.id: event
        for event in order.events
        if (line := remade_line(order, event)) is not None and line.sent_at is not None
    }
    targets = _targets(order, remakes)
    vouched = vouched_events(order)
    ready_lines = kitchen_ready_lines(order, staff=staff)
    ready_remakes = kitchen_ready_remakes(order, staff=staff)
    first: set[UUID] = set()
    replaced: set[UUID] = set()
    replacing: set[UUID] = set()
    for remake_id, event in remakes.items():
        target = targets[remake_id]
        if not counts(event, vouched) or target is None or _loops_back(remake_id, targets):
            continue
        if target == _FIRST:
            line = remade_line(order, event)
            if line is not None and line.id not in ready_lines:
                first.add(line.id)
                replacing.add(remake_id)
        elif isinstance(target, UUID) and target not in ready_remakes:
            replaced.add(target)
            replacing.add(remake_id)
    return Replacements(frozenset(first), frozenset(replaced), frozenset(replacing))
