"""TM-2089 (proposed, recommended default, waiter loop r111): "Quitar" on the table's allergy on
the server (migration 20261230090000). A `table_allergy_cleared` is stored with its order like any
event. On an order already sent to the kitchen, one whose person holds no `pos.void` and that
names no manager is stored, never refused, marked `unproven` in the database and flags the order
`permission_missing`: the allergy still shows. A manager's own clear takes it off."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from pydantic import JsonValue
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import table_allergy

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 2)


def _event(
    kind: p.OrderEventKind, device: UUID, by: UUID, at: dt.datetime, data: dict[str, JsonValue]
) -> p.OrderEvent:
    return p.OrderEvent(id=uuid4(), kind=kind, at=at, by=by, device_id=device, data=data)


@pytest.mark.parametrize("who", ["cashier", "manager"])
def test_a_clear_after_a_send_needs_a_manager(rig: Rig, who: str) -> None:
    tablet = rig.device()
    waiter = rig.person("cashier")
    clearer = waiter if who == "cashier" else rig.person("manager")
    base = paid_order(rig, tablet, waiter, on(DAY, 13), 2800)
    sent = _event(p.OrderEventKind.sent, tablet, waiter, on(DAY, 13) + dt.timedelta(minutes=1), {})
    mark_at = on(DAY, 13) + dt.timedelta(minutes=2)
    codes: list[JsonValue] = ["tree_nuts"]
    mark = _event(p.OrderEventKind.table_allergy, tablet, waiter, mark_at, {"allergens": codes})
    clear_at = mark_at + dt.timedelta(minutes=1)
    ids: list[JsonValue] = [str(mark.id)]
    clear = _event(
        p.OrderEventKind.table_allergy_cleared, tablet, clearer, clear_at,
        {"event_ids": ids, "allergens": codes},
    )  # fmt: skip
    rig.sent_on_order_day = True
    try:
        marked = edited(base, events=[*base.events, sent, mark], updated_at=mark_at)
        _, answer = pushed(rig, tablet, [marked])
        assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
        cleared = edited(marked, events=[*marked.events, clear], updated_at=clear_at)
        _, answer = pushed(rig, tablet, [cleared])
    finally:
        rig.sent_on_order_day = False

    result = answer.results[0]
    assert result.outcome in {PushOutcome.applied, PushOutcome.merged}, result
    stored = rig.stored(base.id)
    assert stored is not None
    (held,) = [e for e in stored.events if e.id == clear.id]
    if who == "cashier":
        assert p.SyncFlag.permission_missing in result.flags, result
        assert held.unproven is True
        found = table_allergy(stored)
        assert found is not None and found.allergens == ["tree_nuts"]
    else:
        assert p.SyncFlag.permission_missing not in result.flags, result
        assert held.unproven is False
        assert table_allergy(stored) is None
