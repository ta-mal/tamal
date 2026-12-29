"""#2095 in the mock: "Rehacer" on a closed (paid) split bill. The tablet pushes the closed order
with one more fact, a `line_remade` event; the mock stores it (never refuses it, never flags it:
a remake is not a sale), the bill stays closed and paid with the same payments, and the event
gets the dish's cost. The demo's one closed bill is put back as it was after the test."""

import datetime as dt
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)


def _push(order: p.Order) -> PushResult:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    [result] = PushResponse.model_validate(answer.json()).results
    return result


@pytest.fixture
def closed_bill(monkeypatch: pytest.MonkeyPatch) -> p.Order:
    """The demo's closed split bill; the mock's copy and its receipts are restored afterwards."""
    found = next(o for _, o in STATE.orders.values() if o.status is p.OrderStatus.closed)
    monkeypatch.setitem(STATE.orders, found.id, STATE.orders[found.id])
    for name in ("payments_received", "reversals_received", "events_received", "voids_received"):
        monkeypatch.setattr(STATE, name, dict(getattr(STATE, name)))
    return found


def test_a_remake_on_a_closed_split_bill_is_stored_and_it_stays_paid(closed_bill: p.Order) -> None:
    assert len(closed_bill.checks) > 1 and closed_bill.totals.due == 0
    dish = next(x for x in closed_bill.lines if x.sent_at is not None and x.void is None)
    remake = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.line_remade,
        at=dt.datetime.now(dt.UTC),
        by=demo.ANA,
        device_id=demo.DEVICE_2,
        data={"line_id": str(dish.id)},
        note="Bien caliente",
    )
    pushed = closed_bill.model_copy(update={"events": [*closed_bill.events, remake]})
    result = _push(pushed)
    assert result.outcome is not PushOutcome.rejected, result
    assert result.flags == list(closed_bill.flags), "a remake is not a sale: nothing to flag"
    stored = STATE.orders[closed_bill.id][1]
    assert remake.id in {e.id for e in stored.events}
    assert stored.status is p.OrderStatus.closed and stored.closed_at == closed_bill.closed_at
    assert stored.payments == closed_bill.payments, "no new charge"
    assert stored.totals == closed_bill.totals and stored.totals.due == 0
    assert all(c.status is p.CheckStatus.paid for c in stored.checks)
    (event,) = [e for e in stored.events if e.id == remake.id]
    portion = demo.dish_cost(demo.ITEM[dish.menu_item_id]).cost
    assert portion is not None and dish.qty == int(dish.qty)
    assert event.waste_cost == portion * int(dish.qty), "the server writes the dish's cost"
