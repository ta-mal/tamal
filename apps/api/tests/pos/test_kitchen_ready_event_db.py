"""TM-1407 (proposed): a Cocina screen's `kitchen_ready` event (which station's dishes are ready,
and when) is stored with its order, like any other event (migration 20261222190000)."""

import datetime as dt
from uuid import uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


def test_a_ready_event_is_stored_with_its_order(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    station = uuid4()
    ready = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_ready,
        at=on(DAY, 13),
        by=cashier,
        device_id=tablet,
        data={"station_id": str(station), "line_ids": [str(order.lines[0].id)]},
    )
    order = edited(order, events=[*order.events, ready])

    _, answer = pushed(rig, tablet, [order])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.kitchen_ready]
    assert (kept.id, kept.by, kept.at) == (ready.id, cashier, ready.at)
    assert kept.data["station_id"] == str(station)
