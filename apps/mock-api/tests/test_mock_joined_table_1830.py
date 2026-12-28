"""TM-1830 (proposed): an order a tablet opened on a table another bill took in, after the join, is
stored and flagged `sync_conflict`, never refused; the next pull carries the flag to the tile."""

import datetime as dt
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import (
    PullResponse,
    PushOutcome,
    PushRequest,
    PushResponse,
    PushResult,
    as_json,
)
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _order(table: UUID, opened: dt.datetime, folio: str, **header: object) -> p.Order:
    check_id = uuid4()
    fields: dict[str, object] = {
        "id": uuid4(),
        "location_id": demo.LOC,
        "business_date": demo.TODAY,
        "folio": folio,
        "channel": p.OrderChannel.dine_in,
        "table_id": table,
        "status": p.OrderStatus.open,
        "opened_at": opened,
        "opened_by": demo.ANA,
        "assigned_to": demo.ANA,
        "device_id": demo.DEVICE_2,
        "updated_at": opened,
        "checks": [p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
        "lines": [],
        "totals": ZERO,
    }
    return compute_order(p.Order(**(fields | header)))  # type: ignore[arg-type]


def _push(*orders: p.Order) -> list[PushResult]:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json(list(orders)),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    return PushResponse.model_validate(answer.json()).results


def test_an_order_opened_on_a_joined_table_is_stored_and_flagged() -> None:
    now = dt.datetime.now(dt.UTC)
    five, six = uuid4(), uuid4()
    host = _order(five, now - dt.timedelta(minutes=30), "J-1830-1")
    joined = _order(
        six,
        now - dt.timedelta(minutes=29),
        "J-1830-2",
        status=p.OrderStatus.cancelled,
        cancelled_at=now - dt.timedelta(minutes=10),
        merged_into_order_id=host.id,
    )
    _push(host, joined)
    # a tablet that had not heard of the join seats a new party on table 6
    stale = _order(six, now - dt.timedelta(minutes=2), "J-1830-3")
    [result] = _push(stale)
    assert (result.outcome, result.flags) == (PushOutcome.applied, [p.SyncFlag.sync_conflict])
    # an order opened on it before the join is not flagged
    early = _order(six, now - dt.timedelta(minutes=20), "J-1830-4")
    [before] = _push(early)
    assert (before.outcome, before.flags) == (PushOutcome.applied, [])
    where = {"location_id": str(demo.LOC), "cursor": "0"}
    pulled = PullResponse.model_validate(client.get("/v1/pos/sync/pull", params=where).json())
    mine = next(o for o in pulled.changes.orders if o.id == stale.id)
    assert mine.flags == [p.SyncFlag.sync_conflict]
