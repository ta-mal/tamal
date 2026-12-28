"""#1817 (approved by ERMO 2026-12-27, "para-llevar-en-mesas"): "Entregar" on a take-out paid
before pickup is a `picked_up` event, stored with its closed order like any other event (migration
20261228220000); the order stays closed and its payments untouched. A "+ Agregar" bill's `opened`
event keeps `data.add_on_of` as sent."""

import datetime as dt
from uuid import uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core.handed_out import add_on_of, awaiting_pickup, handed_out_at

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 2)


def test_entregar_is_stored_with_the_closed_takeout(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = edited(
        paid_order(rig, tablet, cashier, on(DAY, 13), 16000), channel=p.OrderChannel.takeout
    )
    _, first = pushed(rig, tablet, [order])
    assert first.results[0].outcome is PushOutcome.applied, first.results[0]
    held = rig.stored(order.id)
    assert held is not None and awaiting_pickup(held)

    tap = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.picked_up, at=on(DAY, 14), by=cashier, device_id=tablet
    )
    _, answer = pushed(rig, tablet, [edited(order, events=[*order.events, tap])])

    # A push of an order the server already holds is answered `merged`, never `applied`.
    assert answer.results[0].outcome is PushOutcome.merged, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.picked_up]
    assert (kept.id, kept.by, kept.at, kept.data) == (tap.id, cashier, tap.at, {})
    assert handed_out_at(stored) == tap.at and not awaiting_pickup(stored)
    assert stored.status is p.OrderStatus.closed and stored.payments == held.payments
    assert SyncFlag.permission_missing not in stored.flags


def test_an_add_on_bill_keeps_the_bill_it_goes_with(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    parent = uuid4()
    order = edited(
        paid_order(rig, tablet, cashier, on(DAY, 15), 4500), channel=p.OrderChannel.takeout
    )
    opened = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.opened,
        at=on(DAY, 15),
        by=cashier,
        device_id=tablet,
        data={"add_on_of": str(parent)},
    )
    order = edited(order, events=[opened, *order.events])

    _, answer = pushed(rig, tablet, [order])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None and add_on_of(stored) == parent
