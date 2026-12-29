"""TM-2089 (proposed, recommended default, waiter loop r111): "Quitar" on the table's allergy.

A wrong chip (Nueces for Cacahuate) can be taken off. The mark is never rewritten: a
`table_allergy_cleared` event, added by id, names the marks it saw and what it takes off. Before
any dish was sent the waiter's own clear counts; once one was sent, the server takes a clear only
with a manager's `pos.void` behind it (its `by` or `authorized_by`): one without it is stored,
marked `unproven`, flags the order `permission_missing` and takes nothing off, so the kitchen keeps
the allergy (the safe side), until a manager's vouch names it. The tablets read the same vectors.
"""

import datetime as dt
import itertools
import json
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, MANAGER, STAFF, WAITER, at, event, line, order

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order, table_allergy, table_allergy_corrections

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
SPEC: dict[str, Any] = json.loads(
    (Path(__file__).parent / "vectors/table_allergy.json").read_text()
)


def _mark(n: int, *, t: float, device: int = 0, allergens: list[str]) -> p.OrderEvent:
    base = event(n, "table_allergy", t=t, device=device)
    return base.model_copy(update={"data": {"allergens": allergens}})


def _clear(
    n: int,
    marks: list[p.OrderEvent],
    allergens: list[str],
    *,
    t: float,
    device: int = 0,
    by: UUID = WAITER,
    authorized_by: UUID | None = None,
) -> p.OrderEvent:
    base = event(n, "table_allergy_cleared", t=t, device=device, by=by, authorized_by=authorized_by)
    data = {"event_ids": [str(m.id) for m in marks], "allergens": allergens}
    return base.model_copy(update={"data": data})


def _with(document: p.Order, *events: p.OrderEvent) -> p.Order:
    return document.model_copy(update={"events": [*document.events, *events]})


def _push(stored: p.Order | None, pushed: p.Order) -> tuple[p.Order, list[SyncFlag]]:
    merged = merge_order(stored, pushed, KNOWS)
    assert merged.result.outcome in {
        PushOutcome.applied,
        PushOutcome.merged,
        PushOutcome.unchanged,
    }, merged.result
    assert merged.document is not None
    return merged.document, list(merged.result.flags)


def _shown(document: p.Order) -> list[str]:
    found = table_allergy(document)
    return [] if found is None else found.allergens


UNSENT = order([line(1)])
SENT = order([line(1).model_copy(update={"sent_at": at(10)})], events=[event(1, "sent", t=10)])
NUTS = _mark(2, t=20, allergens=["tree_nuts"])


def _event_of(document: p.Order, kind: str) -> p.OrderEvent:
    return next(e for e in document.events if e.kind.value == kind)


def test_before_enviar_the_waiter_takes_a_wrong_chip_off_with_no_pin() -> None:
    stored, _ = _push(None, _with(UNSENT, NUTS))
    assert _shown(stored) == ["tree_nuts"]
    cleared, flags = _push(stored, _with(stored, _clear(3, [NUTS], ["tree_nuts"], t=30)))
    assert flags == []
    assert _event_of(cleared, "table_allergy_cleared").unproven is False
    assert table_allergy(cleared) is None
    # Nothing was sent, so the kitchen has nothing to correct.
    assert table_allergy_corrections(cleared).allergens == []


def test_after_enviar_a_managers_pin_takes_it_off_and_the_kitchen_gets_a_correction() -> None:
    stored, _ = _push(None, _with(SENT, NUTS))
    clear = _clear(3, [NUTS], ["tree_nuts"], t=30, authorized_by=MANAGER)
    cleared, flags = _push(stored, _with(stored, clear))
    assert flags == []
    assert _event_of(cleared, "table_allergy_cleared").unproven is False
    assert table_allergy(cleared) is None
    assert table_allergy_corrections(cleared).allergens == ["tree_nuts"]


def test_after_enviar_a_manager_clearing_herself_still_names_her_pin() -> None:
    # Every clear after a send carries the manager's PIN, so the kitchen is always told.
    stored, _ = _push(None, _with(SENT, NUTS))
    bare = _clear(3, [NUTS], ["tree_nuts"], t=30, by=MANAGER)
    marked, flags = _push(stored, _with(stored, bare))
    assert SyncFlag.permission_missing in flags
    assert _shown(marked) == ["tree_nuts"]
    own = _clear(4, [NUTS], ["tree_nuts"], t=40, by=MANAGER, authorized_by=MANAGER)
    cleared, _ = _push(marked, _with(marked, own))
    assert table_allergy(cleared) is None
    assert table_allergy_corrections(cleared).allergens == ["tree_nuts"]


@pytest.mark.parametrize("authorized_by", [None, WAITER], ids=["no PIN", "a waiter's PIN"])
def test_after_enviar_without_a_manager_it_is_stored_flagged_and_the_kitchen_keeps_it(
    authorized_by: UUID | None,
) -> None:
    stored, _ = _push(None, _with(SENT, NUTS))
    clear = _clear(3, [NUTS], ["tree_nuts"], t=30, authorized_by=authorized_by)
    cleared, flags = _push(stored, _with(stored, clear))
    assert SyncFlag.permission_missing in flags
    assert _event_of(cleared, "table_allergy_cleared").unproven is True
    assert _shown(cleared) == ["tree_nuts"]
    assert table_allergy_corrections(cleared).allergens == []
    # A manager's vouch approves it: then it counts, and the kitchen is told.
    vouch = event(4, "event_vouched", t=40, authorized_by=MANAGER)
    vouch = vouch.model_copy(update={"data": {"event_id": str(clear.id), "cycle": 0}})
    approved, after = _push(cleared, _with(cleared, vouch))
    assert SyncFlag.permission_missing not in after
    assert table_allergy(approved) is None
    assert table_allergy_corrections(approved).allergens == ["tree_nuts"]


def test_offline_take_off_then_enviar_in_one_push_needs_no_manager() -> None:
    # Offline: mark, take it off, Enviar (the send at t=10), all in one push.
    mark = _mark(2, t=2, allergens=["tree_nuts"])
    cleared, flags = _push(None, _with(SENT, mark, _clear(3, [mark], ["tree_nuts"], t=5)))
    assert flags == []
    assert table_allergy(cleared) is None


@pytest.mark.parametrize("t", [10, 15], ids=["same instant", "after"])
def test_a_clear_pushed_with_a_send_before_it_waits_for_a_manager(t: float) -> None:
    # The send went first (or at the same instant: the safe side): the kitchen saw the allergy.
    mark = _mark(2, t=2, allergens=["tree_nuts"])
    cleared, flags = _push(None, _with(SENT, mark, _clear(3, [mark], ["tree_nuts"], t=t)))
    assert SyncFlag.permission_missing in flags
    assert _shown(cleared) == ["tree_nuts"]


def test_a_send_the_server_held_needs_a_manager_whatever_the_clear_says_its_clock() -> None:
    stored, _ = _push(None, _with(SENT, NUTS))
    early = _clear(3, [NUTS], ["tree_nuts"], t=1)  # dated before the send it never saw
    cleared, flags = _push(stored, _with(stored, early))
    assert SyncFlag.permission_missing in flags
    assert _shown(cleared) == ["tree_nuts"]


def test_a_clear_the_server_held_stays_as_it_was_when_a_send_arrives_later() -> None:
    stored, _ = _push(None, _with(UNSENT, NUTS, _clear(3, [NUTS], ["tree_nuts"], t=30)))
    sent_line = line(1).model_copy(update={"sent_at": at(40)})
    later = order([sent_line], events=[*stored.events, event(4, "sent", t=40)])
    sent, flags = _push(stored, later)
    assert flags == []
    assert table_allergy(sent) is None


def test_any_order_of_arrival_ends_the_same_and_a_later_mark_still_shows() -> None:
    stored, _ = _push(None, _with(SENT, NUTS))
    clear = _clear(3, [NUTS], ["tree_nuts"], t=30, device=1, authorized_by=MANAGER)
    again = _mark(5, t=25, device=2, allergens=["tree_nuts", "peanut"])
    other = _mark(6, t=35, device=3, allergens=["egg"])
    pushes = [_with(stored, clear), _with(stored, again), _with(stored, other)]
    ends = []
    for each in itertools.permutations(pushes):
        document = stored
        for pushed in each:
            document, _ = _push(document, pushed)
        found = table_allergy(document)
        assert found is not None
        ends.append((found.allergens, found.ids, {e.id: e.unproven for e in document.events}))
    assert all(end == ends[0] for end in ends)
    # The other tablet's mark of the same allergen was not named: it still shows.
    assert ends[0][0] == ["peanut", "tree_nuts", "egg"]


def test_the_same_clear_pushed_twice_is_one_fact() -> None:
    stored, _ = _push(None, _with(SENT, NUTS))
    clear = _clear(3, [NUTS], ["tree_nuts"], t=30, authorized_by=MANAGER)
    once, _ = _push(stored, _with(stored, clear))
    twice, flags = _push(once, _with(stored, clear))
    assert flags == []
    assert twice.events == once.events
    assert table_allergy(twice) is None


def test_a_waiter_marked_clear_keeps_its_mark_when_pushed_again_with_another_mark() -> None:
    stored, _ = _push(None, _with(SENT, NUTS))
    clear = _clear(3, [NUTS], ["tree_nuts"], t=30)
    marked, _ = _push(stored, _with(stored, clear))
    # The device re-sends it as it holds it (unproven false): the server keeps its own mark.
    again, flags = _push(marked, _with(stored, clear))
    assert _event_of(again, "table_allergy_cleared").unproven is True
    assert SyncFlag.permission_missing in flags
    assert _shown(again) == ["tree_nuts"]


# The cases both suites read ------------------------------------------------------------------

_KIND = {
    "table_allergy": p.OrderEventKind.table_allergy,
    "table_allergy_cleared": p.OrderEventKind.table_allergy_cleared,
    "event_vouched": p.OrderEventKind.event_vouched,
}


def _vector_event(raw: dict[str, Any]) -> p.OrderEvent:
    data: dict[str, Any] = {}
    for key in ("allergens", "event_ids", "event_id"):
        if key in raw:
            data[key] = raw[key]
    return p.OrderEvent(
        id=UUID(raw["id"]),
        kind=_KIND[raw["kind"]],
        at=dt.datetime.fromisoformat(raw["at"]),
        by=WAITER,
        authorized_by=MANAGER if raw.get("authorized") else None,
        device_id=UUID(int=20),
        note=raw.get("note"),
        data=data,
        unproven=bool(raw.get("unproven")),
    )


@pytest.mark.parametrize("case", SPEC["cleared"], ids=lambda c: c["name"])
def test_a_cleared_table_allergy_is_the_vectors(case: dict[str, Any]) -> None:
    document = order(events=[_vector_event(raw) for raw in case["events"]])
    found = table_allergy(document)
    expect = case["expect"]
    if expect["table"] is None:
        assert found is None
    else:
        assert found is not None
        assert [str(x) for x in found.ids] == expect["table"]["ids"]
        assert found.allergens == expect["table"]["allergens"]
        assert found.others == expect["table"]["others"]
    corrections = table_allergy_corrections(document)
    assert corrections.allergens == expect["corrections"]["allergens"]
    assert corrections.others == expect["corrections"]["others"]
