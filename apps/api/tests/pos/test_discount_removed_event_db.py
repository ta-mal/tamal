"""#847 (proposed): a tablet's `discount_removed` event (who took a discount off, and when) is
stored with its order, like any other event (migration 20261217130000)."""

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


def test_the_trail_of_a_removed_discount_is_stored_with_its_order(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    removed = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.discount_removed,
        at=on(DAY, 13),
        by=cashier,
        device_id=tablet,
        data={"line_id": str(order.lines[0].id), "kind": "percent", "percent": "10",
              "reason_code": "promo"},
    )  # fmt: skip
    order = edited(order, events=[*order.events, removed])

    _, answer = pushed(rig, tablet, [order])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.discount_removed]
    assert (kept.id, kept.by, kept.at) == (removed.id, cashier, removed.at)
    assert kept.data["reason_code"] == "promo"
