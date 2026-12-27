"""#1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): each part of a
combo goes to its own station.

A combo is a menu item whose required options are its parts ("Menú infantil": a dish, a drink and
a dessert). An option may name its own station (`ModifierOption.station_id`, "Sale por: Barra");
the tablet copies it onto the sold option (`LineModifier.station_id`) when it is another than the
line's own station. The line then has one part per station:

- its own part (`None` here), at the line's station, with the line's name and every option that
  names no other station;
- one part per other station its options name, with the line's name and only those options.

Each part is sent, made, marked "Listo" and remade on its own: a `kitchen_ready` (or a
`line_remade`) whose `data.station_id` is one of the line's other stations is about that part
only; any other station (or none) is about the line's own part, so a line with no option at
another station reads exactly as before. The line is ready once every part is. The price and the
money of the line never change: a part has no price of its own.

Nothing here reads a clock or the order of the events, so any number of devices end the same in
any order of arrival. The tablet's twin is `apps/app/src/local/comboParts.ts`, held to this by
`vectors/combo_parts.json`.
"""

from uuid import UUID

from tamal_contracts.pos import OrderLine


def part_stations(line: OrderLine) -> frozenset[UUID]:
    """The stations of the line's other parts: those its options name that are not its own."""
    return frozenset(
        m.station_id
        for m in line.modifiers
        if m.station_id is not None and m.station_id != line.station_id
    )


def part_of(line: OrderLine, station: object) -> UUID | None:
    """The part of `line` an event of `station` (its `data.station_id`, as pushed) is about: that
    station when it is one of the line's other stations (named in its canonical spelling, as a
    tablet compares the string), else `None`, the line's own part."""
    if not isinstance(station, str):
        return None
    try:
        found = UUID(station)
    except ValueError:
        return None
    if str(found) != station:
        return None
    return found if found in part_stations(line) else None


def parts_of(line: OrderLine) -> frozenset[UUID | None]:
    """Every part of the line: its own (`None`) and one per other station."""
    return frozenset({None, *part_stations(line)})
