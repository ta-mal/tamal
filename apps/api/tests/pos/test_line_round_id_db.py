"""#1261 (proposed, contract v0.64.0): the round a line went out in is stored with the line and
read back with it (migration 20261221090000); a second push of the same line from a device that
sent later keeps the first round, and a line without one stays without."""

import datetime as dt
from uuid import uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts.sync import PushOutcome

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


def test_the_round_of_a_line_is_stored_and_the_earliest_send_keeps_it(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    (first,) = order.lines
    early, late = uuid4(), uuid4()
    one = edited(
        order,
        lines=[first.model_copy(update={"sent_at": on(DAY, 13), "round_id": early})],
    )
    _, answer = pushed(rig, tablet, [one])
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    assert stored.lines[0].round_id == early

    # another tablet sent the same line later, in a round of its own: the first one stands
    two = edited(
        order,
        lines=[first.model_copy(update={"sent_at": on(DAY, 14), "round_id": late})],
    )
    _, answer = pushed(rig, tablet, [two])
    assert answer.results[0].outcome is PushOutcome.unchanged, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    assert (stored.lines[0].sent_at, stored.lines[0].round_id) == (on(DAY, 13), early)


def test_a_line_without_a_round_is_stored_without_one(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    _, answer = pushed(rig, tablet, [order])
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    assert stored.lines[0].round_id is None
