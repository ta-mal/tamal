"""#1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): each part of a combo
goes to its own station.

The cases are the contract's vectors (`vectors/combo_parts.json`), the same the tablet's
`comboParts.vectors.test.ts` reads, so a combo's drink reads ready or not alike on the server and
every tablet, in every order of arrival. The price of the line never changes.
"""

import itertools
import json
from collections.abc import Collection, Mapping
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, at, line, order

from tamal_contracts import pos as p
from tamal_contracts.permissions import Permission
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import (
    kitchen_ready_lines,
    kitchen_ready_parts,
    merge_order,
    part_stations,
    replacements,
)

VECTORS = json.loads((Path(__file__).parent / "vectors/combo_parts.json").read_text())
CASES: list[dict[str, Any]] = VECTORS["cases"]
PEOPLE: dict[str, str] = VECTORS["people"]
STATIONS: dict[str, str] = VECTORS["stations"]
LINES: dict[str, dict[str, Any]] = VECTORS["lines"]
IDS: dict[str, str] = VECTORS["ids"]
DEVICE = UUID(int=20)


def _staff() -> dict[UUID, Collection[Permission]]:
    return {
        UUID(PEOPLE[who]): {Permission.pos_kitchen} if kitchen else set()
        for who, kitchen in VECTORS["staff"].items()
    }


def _id(symbol: str) -> str:
    name, _, spelling = symbol.partition("!")
    found = IDS.get(name) or STATIONS.get(name) or LINES.get(name, {}).get("id") or name
    return found.upper() if spelling == "upper" else found


def _value(raw: Any) -> Any:
    if isinstance(raw, list):
        return [_id(x) for x in raw]
    return _id(raw) if isinstance(raw, str) else raw


def _line(n: int, symbol: str) -> p.OrderLine:
    spec = LINES[symbol]
    return line(n).model_copy(
        update={
            "id": UUID(spec["id"]),
            "station_id": UUID(STATIONS[spec["station"]]),
            "sent_at": at(0),
            "modifiers": [
                p.LineModifier(
                    group_id=UUID(int=700 + i),
                    option_id=UUID(int=800 + i),
                    name=name,
                    station_id=None if station is None else UUID(STATIONS[station]),
                )
                for i, (name, station) in enumerate(spec["modifiers"])
            ],
        }
    )


def _event(n: int, spec: dict[str, Any]) -> p.OrderEvent:
    return p.OrderEvent(
        id=UUID(IDS[spec["id"]]),
        kind=p.OrderEventKind(spec["kind"]),
        at=at(n + 1),
        by=UUID(PEOPLE[spec["by"]]),
        device_id=DEVICE,
        data={key: _value(raw) for key, raw in spec["data"].items()},
    )


def _order(events: list[p.OrderEvent]) -> p.Order:
    return order([_line(n, s) for n, s in enumerate(LINES, start=1)], events=events)


def test_the_parts_each_line_has() -> None:
    for symbol, stations in VECTORS["parts"].items():
        assert part_stations(_line(1, symbol)) == {UUID(STATIONS[s]) for s in stations}, symbol


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_vectors_in_every_order_of_arrival(case: dict[str, Any]) -> None:
    events = [_event(n, spec) for n, spec in enumerate(case["events"])]
    staff: Mapping[UUID, Collection[Permission]] = _staff()
    expect = case["expect"]
    parts = {
        (UUID(LINES[x]["id"]), None if s is None else UUID(STATIONS[s]))
        for x, s in expect["ready_parts"]
    }
    ready = {UUID(LINES[x]["id"]) for x in expect["ready"]}
    replacing = {UUID(IDS[x]) for x in expect["replacing"]}
    first = {UUID(LINES[x]["id"]) for x in expect["first_tickets"]}
    for arrival in itertools.permutations(events):
        document = _order(list(arrival))
        assert kitchen_ready_parts(document, staff=staff, canonical=True) == parts, case["name"]
        assert kitchen_ready_lines(document, staff=staff, canonical=True) == ready, case["name"]
        assert kitchen_ready_lines(document, staff=staff) == ready, case["name"]
        found = replacements(document, staff=staff)
        assert found.replacing == replacing, case["name"]
        assert found.first_tickets == first, case["name"]


def test_a_combo_with_a_part_at_barra_keeps_its_one_price() -> None:
    """The server stores the line's station on each option as it came and its amounts are the
    line's own: a part has no price, and nothing is flagged for it."""
    combo = _line(1, "COMBO").model_copy(update={"sent_at": None, "menu_item_id": ITEMS[0]})
    plain = combo.model_copy(
        update={"modifiers": [m.model_copy(update={"station_id": None}) for m in combo.modifiers]}
    )
    stored = []
    for each in (combo, plain):
        merged = merge_order(None, order([each]), CTX)
        assert merged.result.outcome is PushOutcome.applied
        assert merged.result.flags == []
        assert merged.document is not None
        stored.append(merged.document)
    assert stored[0].totals == stored[1].totals
    assert stored[0].lines[0].amounts == stored[1].lines[0].amounts
    barra = UUID(STATIONS["BARRA"])
    assert [m.station_id for m in stored[0].lines[0].modifiers] == [None, barra, None]
