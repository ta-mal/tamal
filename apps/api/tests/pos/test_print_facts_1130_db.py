"""#1130 / #1131 (contract v0.57.3): a `print_failed` of a kitchen ticket may say
`sent_anyway: true` and a `precheck_printed` may say `on_screen: true`. `data` is stored whole
(`pos_order_event.data jsonb`) and read back whole; these keys need no server code."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from pydantic import JsonValue
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


def _event(
    kind: p.OrderEventKind, tablet: UUID, by: UUID, data: dict[str, JsonValue]
) -> p.OrderEvent:
    return p.OrderEvent(id=uuid4(), kind=kind, at=on(DAY, 13), by=by, device_id=tablet, data=data)


def test_sent_anyway_and_on_screen_are_stored_and_union_by_id_keeps_one_of_each(
    rig: Rig,
) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY, 13), 2800)
    sent_at = on(DAY, 13)
    line = order.lines[0].model_copy(update={"sent_at": sent_at})
    failed = _event(
        p.OrderEventKind.print_failed, tablet, cashier,
        {"ticket": "kitchen", "station_id": str(uuid4()), "line_ids": [str(line.id)],
         "reason": "paper_out", "sent_anyway": True},
    )  # fmt: skip
    precheck = _event(
        p.OrderEventKind.precheck_printed, tablet, cashier,
        {"ticket": "precheck", "on_screen": True},
    )  # fmt: skip
    order = edited(order, lines=[line], events=[*order.events, failed, precheck])

    _, answer = pushed(rig, tablet, [order])
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    # the same events again, plus a later one: still one of each, a later push does not move sent_at
    later = _event(p.OrderEventKind.print_failed, tablet, cashier,
                   {"ticket": "kitchen", "reason": "timeout"})  # fmt: skip
    again = edited(order, events=[*order.events, later])
    _, second = pushed(rig, tablet, [again])
    # a second push of the same order with one more event merges into the stored one
    assert second.results[0].outcome in (PushOutcome.applied, PushOutcome.merged), second.results[0]

    stored = rig.stored(order.id)
    assert stored is not None
    by_id = {e.id: e for e in stored.events}
    assert len([e for e in stored.events if e.id in (failed.id, precheck.id)]) == 2
    assert by_id[failed.id].data == failed.data
    assert by_id[failed.id].data["sent_anyway"] is True
    assert by_id[precheck.id].data == precheck.data
    assert by_id[precheck.id].data["on_screen"] is True
    assert by_id[later.id].data == {"ticket": "kitchen", "reason": "timeout"}
    assert [x.sent_at for x in stored.lines if x.id == line.id] == [sent_at]
