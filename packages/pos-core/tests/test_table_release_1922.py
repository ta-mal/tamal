"""#1922 (proposed, recommended default (waiter loop r74) "liberar-mesa"): a table released.

When the last unsent dish of a bill nothing came of goes, the tablet frees the table with the
existing `cancelled` event of such a bill (no permission, contract 5.2), marked
`data.released: true`. Status only moves forward (5.1 rule 3), so the release stands; a line
another tablet added or sent meanwhile is kept by id and the order is stored and flagged
`sync_conflict` (a person looks), never refused, in either order of arrival. The tablets read
the same vectors (`packages/api-contracts/vectors/table_release.json`).
"""

import json
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import (
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.release import is_release, released_over_a_line
from tamal_pos_core.shift_report import counts_as_ticket

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
SPEC: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "packages/api-contracts/vectors/table_release.json").read_text()
)
LINES = {"L1": uid(2, 1), "L2": uid(2, 2, device=2)}
BASE = order([line(1)])


def _removed(document: p.Order, names: list[str], t: float) -> p.Order:
    gone = {LINES[name] for name in names}
    lines = [
        x.model_copy(
            update={
                "void": p.LineVoid(at=at(t), by=WAITER, reason_code="not_sent", was_prepared=False)
            }
        )
        if x.id in gone and x.void is None
        else x
        for x in document.lines
    ]
    return edit(document, t, lines=lines)


def _release(document: p.Order, t: float) -> p.Order:
    released = event(50, "cancelled", t=t, device=1, cycle=0)
    data = {**released.data, SPEC["release"]["data_key"]: True}
    released = released.model_copy(
        update={"data": data, "reason_code": SPEC["release"]["reason_code"]}
    )
    return edit(
        document,
        t,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(t),
        events=[*document.events, released],
    )


def _device_a(ops: dict[str, Any]) -> p.Order:
    return _release(_removed(BASE, ops.get("remove", []), 20), 21)


def _device_b(ops: dict[str, Any]) -> p.Order:
    document = BASE
    if added := ops.get("add"):
        new = [line(2, t=22, device=2) for name in added if name == "L2"]
        document = edit(document, 22, lines=[*document.lines, *new])
    if sent := ops.get("send"):
        ids = {LINES[name] for name in sent}
        lines = [
            x.model_copy(update={"sent_at": at(23)}) if x.id in ids else x for x in document.lines
        ]
        events = [*document.events, event(60, "sent", t=23, device=2)]
        document = edit(document, 23, lines=lines, events=events)
    if removed := ops.get("remove"):
        document = _removed(document, removed, 24)
    if ops.get("pay"):
        document = edit(document, 24, payments=[payment(70, 1000, t=24, device=2)])
    if ops.get("cancel"):
        cancelled = event(61, "cancelled", t=25, device=2, cycle=0)
        cancelled = cancelled.model_copy(update={"reason_code": "opened_by_mistake"})
        document = edit(
            document,
            25,
            status=p.OrderStatus.cancelled,
            cancelled_at=at(25),
            events=[*document.events, cancelled],
        )
    return document


def _merged(stored: p.Order | None, pushed: p.Order) -> tuple[p.Order, list[p.SyncFlag]]:
    merged = merge_order(stored, pushed, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged.document, merged.result.flags


def _live(document: p.Order) -> set[UUID]:
    return {x.id for x in document.lines if x.void is None and x.superseded_by is None}


@pytest.mark.parametrize("case", SPEC["merge"], ids=[c["name"] for c in SPEC["merge"]])
def test_vectors_end_the_same_in_either_order_of_arrival(case: dict[str, Any]) -> None:
    stored, _ = _merged(None, BASE)
    a = _device_a(case["a"])
    pushes = [a] if case["b"] is None else [a, _device_b(case["b"])]
    expect = case["expect"]
    for arrival in (pushes, pushes[::-1]):
        document = stored
        flags: list[p.SyncFlag] = []
        for pushed in arrival:
            document, flags = _merged(document, pushed)
        assert document.status.value == expect["status"]
        assert _live(document) == {LINES[name] for name in expect["live"]}
        # Every line any tablet made is kept, by id.
        assert {x.id for x in document.lines} >= {x.id for d in arrival for x in d.lines}
        assert sorted(f.value for f in flags) == expect["flags"]
        over = expect.get("over_a_line", "sync_conflict" in expect["flags"])
        assert released_over_a_line(document) == over
        # The corte and the day's sales: a release nothing came of is no cancelled ticket.
        assert counts_as_ticket(document) == expect["ticket"]


def test_a_release_is_a_cancel_nothing_came_of_so_it_needs_no_permission() -> None:
    document, flags = _merged(_merged(None, BASE)[0], _device_a({"remove": ["L1"]}))
    assert document.status is p.OrderStatus.cancelled
    assert flags == []
    [released] = [e for e in document.events if e.kind is p.OrderEventKind.cancelled]
    assert is_release(released)


def test_a_cancel_with_no_marker_or_a_managers_approval_is_no_release() -> None:
    plain = event(1, "cancelled", cycle=0)
    assert not is_release(plain)
    marked = plain.model_copy(update={"data": {"cycle": 0, "released": True}})
    assert is_release(marked)
    approved = marked.model_copy(update={"authorized_by": MANAGER})
    assert not is_release(approved)
    # Only `true` marks it: a text or a number from a broken tablet does not.
    assert not is_release(plain.model_copy(update={"data": {"cycle": 0, "released": "yes"}}))


def test_a_release_of_an_earlier_cycle_does_not_hold_a_reopened_bill() -> None:
    # Released (cycle 0), reopened by a manager, a dish added, cancelled by a manager (cycle 1):
    # the standing cancel is the manager's, so the dish on it is no sync conflict.
    document = _device_a({"remove": ["L1"]})
    reopened = event(70, "reopened", t=30, by=WAITER, authorized_by=MANAGER, cycle=1)
    managed = event(71, "cancelled", t=40, by=WAITER, authorized_by=MANAGER, cycle=1)
    document = edit(
        document,
        40,
        reopen_count=1,
        lines=[*document.lines, line(3, t=35)],
        events=[*document.events, reopened, managed],
        cancelled_at=at(40),
    )
    assert not released_over_a_line(document)
