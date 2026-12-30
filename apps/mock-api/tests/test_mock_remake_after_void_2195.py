"""TM-2195 in the mock: a "Rehacer" made on a tablet that had not seen another tablet's void of
the dish. Whichever push arrives first, the mock stores the remake (never drops it), the void
stands, the bill stays as the void left it and the order is flagged `remake_after_void`. The
demo's open bill is put back as it was after each arrival order."""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
_RECEIVED = ("payments_received", "reversals_received", "events_received", "voids_received")


def _push(order: p.Order, device: UUID) -> PushResult:
    body = PushRequest(
        device_id=device,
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
def open_bill(monkeypatch: pytest.MonkeyPatch) -> Iterator[p.Order]:
    found = demo.OPEN_ORDER
    monkeypatch.setitem(STATE.orders, found.id, STATE.orders[found.id])
    for name in _RECEIVED:
        monkeypatch.setattr(STATE, name, dict(getattr(STATE, name)))
    yield STATE.orders[found.id][1]


def _restore(order_id: UUID, saved: Any, received: dict[str, dict[Any, Any]]) -> None:
    STATE.orders[order_id] = saved
    for name, copy in received.items():
        setattr(STATE, name, dict(copy))


@pytest.mark.parametrize("remake_after", [True, False], ids=["remake after", "void after"])
def test_both_arrival_orders_keep_the_remake_and_end_the_same(
    open_bill: p.Order, remake_after: bool
) -> None:
    now = dt.datetime.now(dt.UTC).replace(microsecond=0)
    dish = next(x for x in open_bill.lines if x.sent_at is not None and x.void is None)
    void_at, remake_at = (now, now + dt.timedelta(seconds=30))
    if not remake_after:
        void_at, remake_at = remake_at, void_at
    voided = dish.model_copy(
        update={
            "void": p.LineVoid(
                at=void_at, by=demo.MARISOL, reason_code="wrong_item", was_prepared=False
            )
        }
    )
    manager = open_bill.model_copy(
        update={"lines": [voided if x.id == dish.id else x for x in open_bill.lines]}
    )
    remake = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.line_remade,
        at=remake_at,
        by=demo.ANA,
        device_id=demo.DEVICE_2,
        reason_code="came_out_wrong",
        data={"line_id": str(dish.id)},
    )
    waiter = open_bill.model_copy(update={"events": [*open_bill.events, remake]})
    saved = STATE.orders[open_bill.id]
    received = {name: dict(getattr(STATE, name)) for name in _RECEIVED}
    ends: list[p.Order] = []
    pushes = [(manager, demo.DEVICE), (waiter, demo.DEVICE_2)]
    for arrival in (pushes, pushes[::-1]):
        _restore(open_bill.id, saved, received)
        for document, device in arrival:
            result = _push(document, device)
            assert result.outcome is not PushOutcome.rejected, result
        stored = STATE.orders[open_bill.id][1]
        assert remake.id in {e.id for e in stored.events}, "the remake is stored, never dropped"
        assert next(x for x in stored.lines if x.id == dish.id).void is not None, "the void stands"
        assert (p.SyncFlag.remake_after_void in stored.flags) is remake_after
        ends.append(stored)
    assert ends[0].totals == ends[1].totals, "the bill is as the void left it, either way"
    assert ends[0].flags == ends[1].flags
    assert {e.id for e in ends[0].events} == {e.id for e in ends[1].events}
