"""#1811 (proposed, recommended default "pasar-a-estacion", waiter loop r47): "Pasar a…" moves a
dish to another station.

A move is a `kitchen_moved` event; the line is never rewritten. The cases are the contract's vectors
(`packages/api-contracts/vectors/kitchen_moves.json`), the same the tablet's
`kitchenMoves.vectors.test.ts` reads, so a dish is at the same station and reads ready or not alike
on the server and every tablet, in every order of arrival. The server stores and flags a move by a
person without `pos.kitchen` (`permission_missing`) or to a station that is not one of the
location's, archived ones included (`sync_conflict`), never refusing it.
"""

import datetime as dt
import itertools
import json
from collections.abc import Collection, Mapping
from dataclasses import replace
from decimal import Decimal as D
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, STAFF, at, event, line, order

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import kitchen_ready_lines, line_stations, merge_order

VECTORS = json.loads(
    (Path(__file__).parents[2] / "api-contracts/vectors/kitchen_moves.json").read_text()
)
CASES: list[dict[str, Any]] = VECTORS["cases"]
PEOPLE: dict[str, str] = VECTORS["people"]
STATIONS: dict[str, str] = VECTORS["stations"]
LINES: dict[str, dict[str, Any]] = VECTORS["lines"]
IDS: dict[str, str] = VECTORS["ids"]
DEVICE = UUID(int=20)
T0 = dt.datetime(2026, 12, 27, 13, 0, tzinfo=dt.UTC)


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


def _event(spec: dict[str, Any]) -> p.OrderEvent:
    return p.OrderEvent(
        id=UUID(IDS[spec["id"]]),
        kind=p.OrderEventKind(spec["kind"]),
        at=T0 + dt.timedelta(seconds=spec["t"]),
        by=UUID(PEOPLE[spec["by"]]),
        device_id=DEVICE,
        unproven=spec.get("unproven", False),
        data={key: _value(raw) for key, raw in spec["data"].items()},
    )


def _line(n: int, spec: dict[str, Any]) -> p.OrderLine:
    part = spec.get("part")
    modifiers = (
        [
            p.LineModifier(
                group_id=UUID(int=500),
                option_id=UUID(int=501),
                name="Agua de jamaica",
                station_id=UUID(STATIONS[part]),
            )
        ]
        if part
        else []
    )
    return line(n).model_copy(
        update={
            "id": UUID(spec["id"]),
            "station_id": UUID(STATIONS[spec["station"]]),
            "sent_at": T0 if spec["sent"] else None,
            "modifiers": modifiers,
        }
    )


def _order(events: list[p.OrderEvent]) -> p.Order:
    lines = [_line(n, spec) for n, spec in enumerate(LINES.values(), 1)]
    return order(lines, events=events)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_vectors_in_every_order_of_arrival(case: dict[str, Any]) -> None:
    events = [_event(spec) for spec in case["events"]]
    staff: Mapping[UUID, Collection[Permission]] = _staff()
    stations = {
        UUID(LINES[k]["id"]): UUID(STATIONS[v]) for k, v in case["expect"]["stations"].items()
    }
    ready = {UUID(LINES[x]["id"]) for x in case["expect"]["ready"]}
    for arrival in itertools.permutations(events):
        document = _order(list(arrival))
        moved = line_stations(document, staff=staff)
        assert {k: v.station_id for k, v in moved.items()} == stations, case["name"]
        assert kitchen_ready_lines(document, staff=staff, canonical=True) == ready, case["name"]


def test_a_move_keeps_its_origin_and_who_did_it() -> None:
    (case,) = [c for c in CASES if c["name"] == "a move takes the drink to Barra"]
    document = _order([_event(spec) for spec in case["events"]])
    (move,) = line_stations(document, staff=_staff()).values()
    assert move.from_station_id == UUID(STATIONS["COCINA"])
    assert move.event_id == UUID(IDS["M1"])
    assert move.at == T0 + dt.timedelta(seconds=10)


def test_a_move_in_microseconds_is_read_to_the_millisecond_as_a_tablet_reads_it() -> None:
    # A move 0.4 ms after a "Listo" reads at the same millisecond on a tablet: the Listo stands.
    dish = _line(1, LINES["L1"])
    ready = _event(
        {"id": "R1", "kind": "kitchen_ready", "by": "cook", "t": 10, "data": {
            "station_id": "COCINA", "line_ids": ["L1"]}}
    )  # fmt: skip
    move = _event(
        {"id": "M1", "kind": "kitchen_moved", "by": "cook", "t": 10, "data": {
            "line_id": "L1", "from_station_id": "COCINA", "to_station_id": "BARRA"}}
    )  # fmt: skip
    move = move.model_copy(update={"at": move.at + dt.timedelta(microseconds=400)})
    document = order([dish], events=[ready, move])
    assert line_stations(document, staff=_staff()) == {}


COOK, SUPPORT = UUID(int=15), UUID(int=16)
COCINA, BARRA, ELSEWHERE = UUID(int=30), UUID(int=31), UUID(int=99)
KNOWS = replace(
    CTX,
    staff=STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen], SUPPORT: ROLE_PERMISSIONS[Role.support]},
    menu_item_ids=ITEMS,
    station_ids=frozenset({COCINA, BARRA}),
)


def _moved(by: UUID, to: object) -> p.Order:
    dish = line(1).model_copy(update={"station_id": COCINA, "sent_at": at(0), "qty": D("1")})
    move = event(1, "kitchen_moved", t=60, by=by).model_copy(
        update={
            "data": {"line_id": str(dish.id), "from_station_id": str(COCINA), "to_station_id": to}
        }
    )
    return order([dish], events=[move])


def _flags(pushed: p.Order) -> list[SyncFlag]:
    merged = merge_order(None, pushed, KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.document is not None
    assert [e.id for e in merged.document.events] == [e.id for e in pushed.events]
    return merged.result.flags


def test_a_cooks_move_to_one_of_the_location_stations_raises_nothing() -> None:
    assert _flags(_moved(COOK, str(BARRA))) == []


def test_a_move_by_someone_without_pos_kitchen_is_stored_and_flagged() -> None:
    assert _flags(_moved(SUPPORT, str(BARRA))) == [SyncFlag.permission_missing]


@pytest.mark.parametrize(
    "to", [str(ELSEWHERE), str(BARRA).upper(), None, 7], ids=["unknown", "upper", "null", "number"]
)
def test_a_move_to_a_station_the_location_has_not_is_stored_and_held(to: object) -> None:
    assert _flags(_moved(COOK, to)) == [SyncFlag.sync_conflict]


def test_without_the_stations_the_destination_is_not_checked() -> None:
    merged = merge_order(None, _moved(COOK, str(ELSEWHERE)), replace(KNOWS, station_ids=None))
    assert merged.result.flags == []
