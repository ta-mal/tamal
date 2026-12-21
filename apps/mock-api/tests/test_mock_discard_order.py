"""A browser test takes away the open order it left on the shared mock: the order is cancelled
(a new number, so the next pull of every tablet brings it) and the floor stops listing it."""

import datetime as dt
from uuid import uuid4

from tamal_contracts import pos as p
from tamal_mock_api import demo
from tamal_mock_api.state import PosState


def test_an_open_order_is_cancelled_and_comes_with_the_next_pull() -> None:
    state = PosState()
    before = state.seq
    at = demo.at(20)
    gone = state.discard_open_order(demo.OPEN_ORDER.id, at)
    assert gone is not None
    assert gone.status is p.OrderStatus.cancelled
    assert gone.cancelled_at == at
    assert gone.events[-1].kind is p.OrderEventKind.cancelled
    assert demo.OPEN_ORDER.id not in {o.id for o in state.open_orders()}
    assert state.orders[demo.OPEN_ORDER.id][0] > before


def test_a_second_discard_and_an_unknown_order_say_there_is_none() -> None:
    state = PosState()
    at: dt.datetime = demo.at(20)
    assert state.discard_open_order(demo.OPEN_ORDER.id, at) is not None
    assert state.discard_open_order(demo.OPEN_ORDER.id, at) is None
    assert state.discard_open_order(uuid4(), at) is None
