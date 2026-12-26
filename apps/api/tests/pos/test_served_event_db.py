"""#1543 (proposed): a waiter's "Lista para servir" tap is a `served` event stored with its order,
like any other event (migration 20261226000000). Two tablets that both tap it, in either order of
arrival, leave the server with both events and the earliest one standing for each dish."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import served_at

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


def _served(device: UUID, by: UUID, at: dt.datetime, lines: list[UUID]) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.served,
        at=at,
        by=by,
        device_id=device,
        data={"line_ids": [str(x) for x in lines]},
    )


def test_a_served_event_is_stored_with_its_order(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("cashier")
    order = paid_order(rig, tablet, waiter, on(DAY, 13), 2800)
    served = _served(tablet, waiter, on(DAY, 13) + dt.timedelta(minutes=20), [order.lines[0].id])
    order = edited(order, events=[*order.events, served])

    _, answer = pushed(rig, tablet, [order])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.served]
    assert (kept.id, kept.by, kept.at) == (served.id, waiter, served.at)
    assert served_at(stored) == {order.lines[0].id: served.at}


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_tablets_tapping_served_end_the_same_in_either_order(rig: Rig, first: str) -> None:
    a, b = rig.device(), rig.device()
    waiter = rig.person("cashier")
    base = paid_order(rig, a, waiter, on(DAY, 13), 2800, 1500)
    # Each push is received when its tablet made it, so no clock is off.
    rig.sent_on_order_day = True
    try:
        _, answer = pushed(rig, a, [base])
    finally:
        rig.sent_on_order_day = False
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    assert answer.results[0].flags == [], answer.results[0]
    one, two = base.lines[0].id, base.lines[1].id
    early = on(DAY, 13) + dt.timedelta(minutes=20)
    late = early + dt.timedelta(minutes=3)
    # A taps first for the first dish; B, not yet synced, taps later for both.
    # Each copy says when its tablet last changed it (the push's clock is checked against it).
    tapped_a, tapped_b = _served(a, waiter, early, [one]), _served(b, waiter, late, [one, two])
    from_a = edited(base, events=[*base.events, tapped_a], updated_at=early)
    from_b = edited(base, events=[*base.events, tapped_b], updated_at=late)
    arrivals = [(a, from_a), (b, from_b)] if first == "a" else [(b, from_b), (a, from_a)]

    rig.sent_on_order_day = True
    try:
        for tablet, document in arrivals:
            _, answer = pushed(rig, tablet, [document])
            assert answer.results[0].outcome in {PushOutcome.applied, PushOutcome.merged}
            assert answer.results[0].flags == [], answer.results[0]
    finally:
        rig.sent_on_order_day = False

    stored = rig.stored(base.id)
    assert stored is not None
    assert sum(e.kind is p.OrderEventKind.served for e in stored.events) == 2
    assert served_at(stored) == {one: early, two: late}
