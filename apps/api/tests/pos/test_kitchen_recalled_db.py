"""#1658 (contract v0.138.0, proposed, recommended default): "Volver a cocina" is a
`kitchen_recalled` event stored with its order like any other (migration 20261226180000). The
"Listo" it names is stored unchanged; a recall by a person without `pos.kitchen` is stored and
flagged `permission_missing`, never refused; two tablets in either order of arrival end the same."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import kitchen_ready_lines

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
STATION = UUID(int=30)


def _ready(device: UUID, by: UUID, at: dt.datetime, lines: list[UUID]) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_ready,
        at=at,
        by=by,
        device_id=device,
        data={"station_id": str(STATION), "line_ids": [str(x) for x in lines]},
    )


def _recall(device: UUID, by: UUID, at: dt.datetime, ready: p.OrderEvent) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_recalled,
        at=at,
        by=by,
        device_id=device,
        data={"station_id": str(STATION), "event_ids": [str(ready.id)]},
    )


def test_a_recall_is_stored_and_the_listo_it_names_is_not_rewritten(rig: Rig) -> None:
    tablet = rig.device()
    cook = rig.person("kitchen")
    waiter = rig.person("cashier")
    order = paid_order(rig, tablet, waiter, on(DAY, 13), 2800)
    ready = _ready(tablet, cook, on(DAY, 13) + dt.timedelta(minutes=10), [order.lines[0].id])
    recall = _recall(tablet, cook, on(DAY, 13) + dt.timedelta(minutes=12), ready)
    order = edited(order, events=[*order.events, ready, recall])

    _, answer = pushed(rig, tablet, [order])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    assert p.SyncFlag.permission_missing not in answer.results[0].flags, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    (kept_ready,) = [e for e in stored.events if e.kind is p.OrderEventKind.kitchen_ready]
    (kept_recall,) = [e for e in stored.events if e.kind is p.OrderEventKind.kitchen_recalled]
    assert (kept_ready.id, kept_ready.at, kept_ready.data) == (ready.id, ready.at, ready.data)
    assert (kept_recall.id, kept_recall.by, kept_recall.data) == (recall.id, cook, recall.data)
    assert kitchen_ready_lines(stored, staff={}) == frozenset()


def test_a_recall_by_a_person_without_pos_kitchen_is_stored_and_flagged(rig: Rig) -> None:
    tablet = rig.device()
    cook = rig.person("kitchen")
    support = rig.person("support")
    waiter = rig.person("cashier")
    order = paid_order(rig, tablet, waiter, on(DAY, 13), 2800)
    ready = _ready(tablet, cook, on(DAY, 13) + dt.timedelta(minutes=10), [order.lines[0].id])
    recall = _recall(tablet, support, on(DAY, 13) + dt.timedelta(minutes=12), ready)
    order = edited(order, events=[*order.events, ready, recall])

    _, answer = pushed(rig, tablet, [order])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    assert p.SyncFlag.permission_missing in answer.results[0].flags, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    assert any(e.id == recall.id for e in stored.events)


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_tablets_listo_and_recall_end_the_same_in_either_order(rig: Rig, first: str) -> None:
    a, b = rig.device(), rig.device()
    cook = rig.person("kitchen")
    waiter = rig.person("cashier")
    base = paid_order(rig, a, waiter, on(DAY, 13), 2800, 1500)
    rig.sent_on_order_day = True
    try:
        _, answer = pushed(rig, a, [base])
    finally:
        rig.sent_on_order_day = False
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    one, two = base.lines[0].id, base.lines[1].id
    early = on(DAY, 13) + dt.timedelta(minutes=10)
    late = early + dt.timedelta(minutes=2)
    # A marks both dishes ready; B, synced with A's "Listo", takes it back and marks one again.
    ready_a = _ready(a, cook, early, [one, two])
    recall_b = _recall(b, cook, late, ready_a)
    later = late + dt.timedelta(seconds=30)
    again_b = _ready(b, cook, later, [one])
    from_a = edited(base, events=[*base.events, ready_a], updated_at=early)
    from_b = edited(base, events=[*base.events, ready_a, recall_b, again_b], updated_at=later)
    arrivals = [(a, from_a), (b, from_b)] if first == "a" else [(b, from_b), (a, from_a)]

    rig.sent_on_order_day = True
    try:
        for index, (tablet, document) in enumerate(arrivals):
            _, answer = pushed(rig, tablet, [document])
            # A's copy brings nothing new when B's, which holds A's "Listo", came first.
            nothing_new = first == "b" and index == 1
            allowed = (
                {PushOutcome.unchanged}
                if nothing_new
                else {PushOutcome.applied, PushOutcome.merged}
            )
            assert answer.results[0].outcome in allowed
    finally:
        rig.sent_on_order_day = False

    stored = rig.stored(base.id)
    assert stored is not None
    kinds = [e.kind for e in stored.events]
    assert kinds.count(p.OrderEventKind.kitchen_ready) == 2
    assert kinds.count(p.OrderEventKind.kitchen_recalled) == 1
    assert kitchen_ready_lines(stored, staff={}) == {one}
