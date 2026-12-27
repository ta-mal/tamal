"""#1658 (proposed, recommended default, waiter loop r20): "Volver a cocina" takes a "Listo" back.

A recall is a `kitchen_recalled` event naming the `kitchen_ready` events it takes back
(`data.event_ids`); the "Listo" itself is never rewritten. The cases are the contract's vectors
(`vectors/kitchen_recall.json`), the same the tablet's `kitchenRecall.vectors.test.ts` reads, so a
ticket reads ready or not alike on the server and every tablet, in every order of arrival. The
server stores and flags a recall by a person without `pos.kitchen`, never refusing it.
"""

import itertools
import json
from collections.abc import Collection, Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, STAFF, at, event, line, order

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import kitchen_ready_lines, merge_order, recalled_ready_events

VECTORS = json.loads((Path(__file__).parent / "vectors/kitchen_recall.json").read_text())
CASES: list[dict[str, Any]] = VECTORS["cases"]
PEOPLE: dict[str, str] = VECTORS["people"]
LINES: dict[str, str] = VECTORS["lines"]
IDS: dict[str, str] = VECTORS["ids"]
DEVICE = UUID(int=20)


def _staff() -> dict[UUID, Collection[Permission]]:
    return {
        UUID(PEOPLE[who]): {Permission.pos_kitchen} if kitchen else set()
        for who, kitchen in VECTORS["staff"].items()
    }


def _id(symbol: str) -> str:
    name, _, spelling = symbol.partition("!")
    found = IDS.get(name, LINES.get(name, name))
    return found.upper() if spelling == "upper" else found


def _value(raw: Any) -> Any:
    if isinstance(raw, list):
        return [_id(x) for x in raw]
    return _id(raw) if isinstance(raw, str) else raw


def _event(n: int, spec: dict[str, Any]) -> p.OrderEvent:
    return p.OrderEvent(
        id=UUID(IDS[spec["id"]]),
        kind=p.OrderEventKind(spec["kind"]),
        at=at(n),
        by=UUID(PEOPLE[spec["by"]]),
        device_id=DEVICE,
        unproven=spec.get("unproven", False),
        data={key: _value(raw) for key, raw in spec["data"].items()},
    )


def _order(events: list[p.OrderEvent]) -> p.Order:
    return order([line(n) for n in (1, 2, 3)], events=events)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_vectors_in_every_order_of_arrival(case: dict[str, Any]) -> None:
    events = [_event(n, spec) for n, spec in enumerate(case["events"])]
    staff: Mapping[UUID, Collection[Permission]] = _staff()
    ready = {UUID(LINES[x]) for x in case["expect"]["ready"]}
    recalled = {UUID(IDS[x]) for x in case["expect"]["recalled"]}
    for arrival in itertools.permutations(events):
        document = _order(list(arrival))
        assert kitchen_ready_lines(document, staff=staff) == ready, case["name"]
        assert recalled_ready_events(document, staff=staff) == recalled, case["name"]


COOK, SUPPORT = UUID(int=15), UUID(int=16)
KNOWS = replace(
    CTX,
    staff=STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen], SUPPORT: ROLE_PERMISSIONS[Role.support]},
    menu_item_ids=ITEMS,
)


def _recalled(by: UUID) -> p.Order:
    dish, station = line(1), str(UUID(int=30))
    ready = event(1, "kitchen_ready", by=COOK).model_copy(
        update={"data": {"station_id": station, "line_ids": [str(dish.id)]}}
    )
    recall = event(2, "kitchen_recalled", t=60, by=by).model_copy(
        update={"data": {"station_id": station, "event_ids": [str(ready.id)]}}
    )
    return order([dish], events=[ready, recall])


def _flags(pushed: p.Order) -> list[SyncFlag]:
    merged = merge_order(None, pushed, KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    return merged.result.flags


def test_a_cooks_recall_raises_nothing() -> None:
    assert _flags(_recalled(COOK)) == []


def test_a_recall_by_someone_without_pos_kitchen_is_stored_and_flagged() -> None:
    pushed = _recalled(SUPPORT)
    merged = merge_order(None, pushed, KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.permission_missing]
    assert merged.document is not None
    kept = [e for e in merged.document.events if e.kind is p.OrderEventKind.kitchen_recalled]
    assert [e.id for e in kept] == [pushed.events[1].id]
    # Flagged, so it does not count: the ticket stays ready.
    staff = {COOK: {Permission.pos_kitchen}, SUPPORT: set[Permission]()}
    assert kitchen_ready_lines(merged.document, staff=staff) == {pushed.lines[0].id}


def test_the_listo_a_recall_names_is_never_rewritten() -> None:
    pushed = _recalled(COOK)
    merged = merge_order(None, pushed, KNOWS)
    assert merged.document is not None
    (ready,) = [e for e in merged.document.events if e.kind is p.OrderEventKind.kitchen_ready]
    assert ready == pushed.events[0]
    assert kitchen_ready_lines(merged.document, staff={COOK: {Permission.pos_kitchen}}) == set()
