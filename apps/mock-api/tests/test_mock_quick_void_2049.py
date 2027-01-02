"""#2049 in the mock: the server's receipt of a line's send is the database's
(`pos_order_line.sent_received_at`): set the first time the line is stored sent, by the mock's
clock and never the tablet's. A waiter's quick void of her own dish received within
`QUICK_VOID.receipt` of it needs no manager; one received later, or pushed with the send, is
stored and flagged `permission_missing`, never refused."""

import datetime as dt
from uuid import UUID, uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED

T = demo.at(13)


def _push(state: PosState, received: dt.datetime, order: p.Order) -> list[SyncFlag]:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received, orders=as_json([order])
    )
    (result,) = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert result.code is None, result  # stored, never refused
    return list(state.orders[order.id][1].flags)


def _sent_beer() -> tuple[p.Order, UUID]:
    base = demo.OPEN_ORDER
    beer = base.lines[0].model_copy(
        update={
            "id": uuid4(),
            "created_by": demo.ANA,
            "created_at": T,
            "sent_at": T,
            "round_id": uuid4(),
            "void": None,
        }
    )
    sent = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.sent,
        at=T,
        by=demo.ANA,
        device_id=demo.DEVICE,
        data={"line_ids": [str(beer.id)]},
    )
    order = base.model_copy(
        update={
            "id": uuid4(),
            "opened_by": demo.ANA,
            "assigned_to": demo.ANA,
            "lines": [beer],
            "events": [sent],
            "payments": [],
            "updated_at": T,
        }
    )
    return compute_order(order), beer.id


def _quick(order: p.Order, line_id: UUID, seconds: float) -> p.Order:
    gone = p.LineVoid(
        at=T + dt.timedelta(seconds=seconds),
        by=demo.ANA,
        reason_code="wrong_item",
        was_prepared=False,
        quick=True,
    )
    lines = [x.model_copy(update={"void": gone}) if x.id == line_id else x for x in order.lines]
    return compute_order(order.model_copy(update={"lines": lines, "updated_at": gone.at}))


def test_the_send_is_received_by_the_mocks_clock_once() -> None:
    state = PosState()
    order, beer = _sent_beer()
    _push(state, T + dt.timedelta(seconds=1), order)
    assert state.sends_received[beer] == T + dt.timedelta(seconds=1)
    _push(state, T + dt.timedelta(seconds=5), order)  # the same again: kept
    assert state.sends_received[beer] == T + dt.timedelta(seconds=1)


def test_a_quick_void_seconds_after_the_send_needs_no_manager() -> None:
    state = PosState()
    order, beer = _sent_beer()
    _push(state, T + dt.timedelta(seconds=1), order)
    flags = _push(state, T + dt.timedelta(seconds=11), _quick(order, beer, 10))
    assert SyncFlag.permission_missing not in flags


def test_a_quick_void_received_late_is_flagged_for_a_manager() -> None:
    state = PosState()
    order, beer = _sent_beer()
    _push(state, T + dt.timedelta(seconds=1), order)
    # The tablet dates it 10 s after Enviar; the mock receives it 5 minutes later.
    flags = _push(state, T + dt.timedelta(minutes=5), _quick(order, beer, 10))
    assert SyncFlag.permission_missing in flags
    assert state.orders[order.id][1].lines[0].void is not None


def test_a_send_and_its_quick_void_in_one_push_are_flagged() -> None:
    state = PosState()
    order, beer = _sent_beer()
    flags = _push(state, T + dt.timedelta(seconds=11), _quick(order, beer, 10))
    assert SyncFlag.permission_missing in flags


def test_another_waiters_quick_void_is_flagged() -> None:
    state = PosState()
    order, beer = _sent_beer()
    _push(state, T + dt.timedelta(seconds=1), order)
    other = _quick(order, beer, 10)
    lines = [
        x.model_copy(update={"void": x.void.model_copy(update={"by": demo.BETO})})
        if x.void is not None
        else x
        for x in other.lines
    ]
    flags = _push(state, T + dt.timedelta(seconds=11), other.model_copy(update={"lines": lines}))
    assert SyncFlag.permission_missing in flags
