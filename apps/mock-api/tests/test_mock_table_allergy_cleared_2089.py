"""TM-2089 (proposed, recommended default, waiter loop r111) in the mock: "Quitar" on the table's
allergy. Before any dish was sent the waiter's clear takes the chip off with no PIN. Once one was
sent the mock (the real server's merge) takes it only with a manager behind it: without one the
clear is stored, marked `unproven`, the order flagged `permission_missing`, and the kitchen keeps
the allergy until a manager vouches. Pushes in any order end the same; a clear sent twice is one."""

import datetime as dt
import itertools
from uuid import UUID, uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED, table_allergy, table_allergy_corrections


def _push(state: PosState, minute: int, document: p.Order) -> PushResult:
    received = demo.at(14, minute)
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received, orders=as_json([document])
    )
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results
    (result,) = [r for r in results if r.id == document.id]
    return result


def _event(kind: p.OrderEventKind, minute: int, **fields: object) -> p.OrderEvent:
    return p.OrderEvent.model_validate(
        {"id": uuid4(), "kind": kind, "at": demo.at(14, minute), "by": demo.ANA}
        | {"device_id": demo.DEVICE}
        | fields
    )


def _mark(minute: int, allergens: list[str]) -> p.OrderEvent:
    return _event(p.OrderEventKind.table_allergy, minute, data={"allergens": allergens})


def _clear(
    minute: int, mark: p.OrderEvent, allergens: list[str], by_manager: bool = False
) -> p.OrderEvent:
    data = {"event_ids": [str(mark.id)], "allergens": allergens}
    extra = {"authorized_by": demo.MARISOL} if by_manager else {}
    return _event(p.OrderEventKind.table_allergy_cleared, minute, data=data, **extra)


def _with(document: p.Order, *events: p.OrderEvent) -> p.Order:
    return document.model_copy(update={"events": [*document.events, *events]})


def _stored(state: PosState, order_id: UUID) -> p.Order:
    return state.orders[order_id][1]


def _shown(document: p.Order) -> list[str]:
    found = table_allergy(document)
    return [] if found is None else found.allergens


def _unsent_order() -> p.Order:
    """A new bill on its own table with one dish nobody sent yet."""
    dish = demo.OPEN_ORDER.lines[0].model_copy(
        update={"id": uuid4(), "sent_at": None, "round_id": None, "void": None}
    )
    opened = _event(p.OrderEventKind.opened, 0)
    bill = demo.OPEN_ORDER.model_copy(
        update={"id": uuid4(), "folio": "B-2089", "lines": [dish], "events": [opened]}
    )
    return compute_order(bill)


def test_before_enviar_the_waiter_takes_the_chip_off_with_no_pin() -> None:
    state = PosState()
    bill = _unsent_order()
    nuts = _mark(1, ["tree_nuts"])
    first = _push(state, 1, _with(bill, nuts))
    assert p.SyncFlag.permission_missing not in first.flags, first
    result = _push(state, 2, _with(bill, nuts, _clear(2, nuts, ["tree_nuts"])))
    assert p.SyncFlag.permission_missing not in result.flags, result
    stored = _stored(state, bill.id)
    assert table_allergy(stored) is None
    assert table_allergy_corrections(stored).allergens == []


def test_after_enviar_a_managers_pin_takes_it_off_and_the_kitchen_is_told() -> None:
    state = PosState()
    bill = demo.OPEN_ORDER
    nuts = _mark(1, ["tree_nuts", "peanut"])
    _push(state, 1, _with(bill, nuts))
    result = _push(state, 3, _with(bill, nuts, _clear(2, nuts, ["tree_nuts"], by_manager=True)))
    assert p.SyncFlag.permission_missing not in result.flags, result
    stored = _stored(state, bill.id)
    assert _shown(stored) == ["peanut"]
    assert table_allergy_corrections(stored).allergens == ["tree_nuts"]


def test_after_enviar_without_a_pin_it_is_stored_flagged_and_still_shown_until_vouched() -> None:
    state = PosState()
    bill = demo.OPEN_ORDER
    nuts = _mark(1, ["tree_nuts"])
    _push(state, 1, _with(bill, nuts))
    clear = _clear(2, nuts, ["tree_nuts"])
    result = _push(state, 3, _with(bill, nuts, clear))
    assert p.SyncFlag.permission_missing in result.flags, result
    stored = _stored(state, bill.id)
    (held,) = [e for e in stored.events if e.id == clear.id]
    assert held.unproven is True
    assert _shown(stored) == ["tree_nuts"]
    vouch = _event(
        p.OrderEventKind.event_vouched, 5, by=demo.MARISOL, authorized_by=demo.MARISOL,
        data={"event_id": str(clear.id), "cycle": stored.reopen_count},
    )  # fmt: skip
    after = _push(state, 6, _with(stored, vouch))
    assert p.SyncFlag.permission_missing not in after.flags, after
    assert table_allergy(_stored(state, bill.id)) is None


def test_any_order_of_arrival_ends_the_same_and_a_duplicate_clear_is_one_fact() -> None:
    bill = demo.OPEN_ORDER
    nuts = _mark(1, ["tree_nuts"])
    clear = _clear(2, nuts, ["tree_nuts"], by_manager=True)
    again = _mark(3, ["tree_nuts"])  # another tablet marks it again, never named by the clear
    pushes = [_with(bill, nuts), _with(bill, nuts, clear), _with(bill, again), _with(bill, clear)]
    ends = []
    for each in itertools.permutations(pushes):
        state = PosState()
        for minute, document in enumerate(each, start=1):
            _push(state, minute, document)
        stored = _stored(state, bill.id)
        kinds = [e.kind for e in stored.events]
        assert kinds.count(p.OrderEventKind.table_allergy_cleared) == 1
        ends.append((_shown(stored), sorted(str(e.id) for e in stored.events)))
    assert all(end == ends[0] for end in ends)
    assert ends[0][0] == ["tree_nuts"]


def test_the_clock_of_the_push_does_not_matter() -> None:
    # Same facts, pushed an hour later: the clear's standing is the same.
    state = PosState()
    bill = demo.OPEN_ORDER
    nuts = _mark(1, ["tree_nuts"])
    clear = _clear(2, nuts, ["tree_nuts"], by_manager=True)
    received = demo.at(15, 30)
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received,
        orders=as_json([_with(bill, nuts, clear)]),
    )  # fmt: skip
    state.push(request, received + dt.timedelta(seconds=1), device_id=demo.DEVICE,
               proof_keys=UNCHECKED)  # fmt: skip
    assert table_allergy(_stored(state, bill.id)) is None
