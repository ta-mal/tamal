"""TM-2126 (waiter loop r122): one ticket per dish, however many tablets tapped "Enviar".

Each "Enviar" adds a `sent` event per station naming the lines it sends (contract 5.6), and the
line's `sent_at` (with its `round_id`) is set once: the earliest stands. Events are a union by id,
so two tablets that tap "Enviar" on one table within a few seconds, before either pulls the
other's, leave two `sent` events naming the same dish. The bill counts the dish once; a station
that drew one ticket per event made it twice.

The rule: at each station, a dish is drawn by the earliest `sent` event of that station naming it
(by the event's own instant, then the smaller id), the same send the line's set-once `sent_at`
keeps. A later event draws only the dishes no earlier event of its station named, and an event
whose dishes were all named before draws nothing (no ticket, no "Adición", no print). Another
station's event is its own: a combo's drink at Barra still draws there (#1725). Nothing here
reads a clock but the events' own, so every device ends the same in any order of arrival.

An event's station is its `data.station_id` as written (the tablet reads an unknown or missing one
as where "Enviar" sends a dish with no station: the first kitchen station). Ids count only in their
canonical spelling. The tablet's twin is `apps/app/src/local/firstSends.ts`, held to this by
`vectors/kitchen_tickets.json`.
"""

from uuid import UUID

from tamal_contracts.pos import Order, OrderEvent, OrderEventKind


def _canonical_ids(raw: object) -> list[UUID]:
    """The ids a `line_ids` names, in its order, once each, only in their canonical spelling."""
    if not isinstance(raw, list):
        return []
    found: list[UUID] = []
    for each in raw:
        if not isinstance(each, str):
            continue
        try:
            target = UUID(each)
        except ValueError:
            continue
        if str(target) == each and target not in found:
            found.append(target)
    return found


# TODO: #2136 key a send with no or an unknown station as the tablet does (first kitchen station).
def _station(event: OrderEvent) -> str | None:
    named = event.data.get("station_id")
    return named if isinstance(named, str) else None


def ticket_lines(order: Order) -> dict[UUID, list[UUID]]:
    """Every `sent` event of `order` with the dishes its ticket draws (empty: no ticket)."""
    sends = sorted(
        (event for event in order.events if event.kind is OrderEventKind.sent),
        key=lambda event: (event.at, event.id),
    )
    named: dict[str | None, set[UUID]] = {}
    drawn: dict[UUID, list[UUID]] = {}
    for event in sends:
        seen = named.setdefault(_station(event), set())
        fresh = [x for x in _canonical_ids(event.data.get("line_ids")) if x not in seen]
        seen.update(fresh)
        drawn[event.id] = fresh
    return drawn
