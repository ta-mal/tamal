"""#1673 (proposed, recommended default, waiter loop r22): a "Rehacer" on a dish still open in
Cocina replaces its ticket; after the dish's "Listo" it is a ticket of its own.

The cases are the contract's vectors (`vectors/remake_replaces.json`), the same the tablet's
`remakeReplaces.vectors.test.ts` reads, so the kitchen reads every case alike on the server and
every tablet, in every order of arrival. The corte counts every remake once either way. Two
tablets pushing the remake and the "Listo" to the server in either order end with the same
document and the same answer; the first ticket's facts are never rewritten.
"""

import itertools
import json
from collections.abc import Collection, Mapping
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, STAFF, at, line, order

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order, replacements
from tamal_pos_core.remakes import remake_totals

VECTORS = json.loads((Path(__file__).parent / "vectors/remake_replaces.json").read_text())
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
        at=at(60 + n),
        by=UUID(PEOPLE[spec["by"]]),
        device_id=DEVICE,
        unproven=spec.get("unproven", False),
        data={key: _value(raw) for key, raw in spec["data"].items()},
    )


def _sent_lines() -> list[p.OrderLine]:
    return [
        line(n).model_copy(update={"id": UUID(LINES[name]), "sent_at": at(30)})
        for n, name in enumerate(("L1", "L2"), start=1)
    ]


def _order(events: list[p.OrderEvent]) -> p.Order:
    return order(_sent_lines(), events=events)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_vectors_in_every_order_of_arrival(case: dict[str, Any]) -> None:
    events = [_event(n, spec) for n, spec in enumerate(case["events"])]
    staff: Mapping[UUID, Collection[Permission]] = _staff()
    want = case["expect"]
    first = {UUID(LINES[x]) for x in want["first"]}
    remakes = {UUID(IDS[x]) for x in want["remakes"]}
    replacing = {UUID(IDS[x]) for x in want["replacing"]}
    ready = {UUID(LINES[x]) for x in want.get("ready", [])}
    for arrival in itertools.permutations(events):
        document = _order(list(arrival))
        got = replacements(document, staff=staff)
        assert got.first_tickets == first, case["name"]
        assert got.remakes == remakes, case["name"]
        assert got.replacing == replacing, case["name"]
        assert got.ready == ready, case["name"]
        count, _, _ = remake_totals([document])
        assert count == want["count"], case["name"]


COOK = UUID(int=15)
KNOWS = replace(CTX, staff=STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen]}, menu_item_ids=ITEMS)
WAITER_TABLET, COCINA_TABLET = UUID(int=21), UUID(int=22)


def _base() -> p.Order:
    dishes = [line(n).model_copy(update={"sent_at": at(30)}) for n in (1, 2)]
    return order(dishes, t=30)


def _waiter_push(base: p.Order) -> tuple[p.Order, p.OrderEvent]:
    """The waiter's tablet: "Rehacer" on dish 1, sin cebolla, at 13:05."""
    remake = p.OrderEvent(
        id=UUID(int=501),
        kind=p.OrderEventKind.line_remade,
        at=at(300),
        by=base.opened_by,
        device_id=WAITER_TABLET,
        note="Sin cebolla",
        data={"line_id": str(base.lines[0].id), "station_id": str(UUID(int=30))},
    )
    return base.model_copy(update={"events": [remake], "updated_at": at(300)}), remake


def _cocina_push(base: p.Order, line_ids: list[UUID]) -> p.Order:
    """The Cocina tablet, its clock 10 minutes behind: "Listo" on the ticket's `line_ids`."""
    ready = p.OrderEvent(
        id=UUID(int=502),
        kind=p.OrderEventKind.kitchen_ready,
        at=at(-600),
        by=COOK,
        device_id=COCINA_TABLET,
        data={"station_id": str(UUID(int=30)), "line_ids": [str(x) for x in line_ids]},
    )
    return base.model_copy(update={"events": [ready], "updated_at": at(-600)})


def _both_orders(first: p.Order, second: p.Order) -> list[p.Order]:
    ends = []
    for a, b in ((first, second), (second, first)):
        one = merge_order(None, a, KNOWS)
        assert one.document is not None
        two = merge_order(one.document, b, KNOWS)
        assert two.result.outcome in {PushOutcome.applied, PushOutcome.merged}
        assert two.document is not None
        ends.append(two.document)
    return ends


def _staff_now() -> dict[UUID, Collection[Permission]]:
    return {COOK: {Permission.pos_kitchen}}


def test_two_tablets_in_either_order_replace_the_open_ticket_alike() -> None:
    base = _base()
    waiter, remake = _waiter_push(base)
    # The cook marks only the other dish of the ticket Listo: the remade dish is still open.
    cocina = _cocina_push(base, [base.lines[1].id])
    ends = _both_orders(waiter, cocina)
    assert {e.id for e in ends[0].events} == {e.id for e in ends[1].events}
    for end in ends:
        got = replacements(end, staff=_staff_now())
        assert got.first_tickets == {base.lines[0].id}
        assert got.replacing == {remake.id}
        # Nothing is rewritten: the remake is stored as the waiter's tablet made it.
        assert next(e for e in end.events if e.id == remake.id).data == remake.data


def test_two_tablets_in_either_order_keep_the_listo_first_alike() -> None:
    """The cook's Listo on the dish, stamped 10 minutes earlier by a slow clock or not, means the
    dish was cooked: the remake is a dish of its own whichever push arrives first."""
    base = _base()
    waiter, _ = _waiter_push(base)
    cocina = _cocina_push(base, [base.lines[0].id, base.lines[1].id])
    for end in _both_orders(waiter, cocina):
        got = replacements(end, staff=_staff_now())
        assert got.first_tickets == frozenset()
        assert got.replacing == frozenset()
        assert remake_totals([end])[0] == 1
