"""#1811 (approved by ERMO 2026-12-27, waiter loop r47, "pasar-a-estacion"): the cook moves a
dish from Cocina to Barra with a `kitchen_moved` fact. The mock stores it as pushed and a pull
gives it to the other tablets; a move to a station that is not one of the location's (archived
ones count) is stored and flagged `sync_conflict`, never refused."""

import datetime as dt
from decimal import Decimal as D
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import (
    PosSnapshot,
    PullResponse,
    PushOutcome,
    PushRequest,
    PushResponse,
    as_json,
)
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
DISH = demo.MENU_ITEMS[0]
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _order(to_station: str) -> p.Order:
    sent_at = dt.datetime.now(dt.UTC) - dt.timedelta(minutes=3)
    check_id = uuid4()
    opened = sent_at - dt.timedelta(minutes=2)
    line = p.OrderLine(
        id=uuid4(),
        menu_item_id=DISH.id,
        name=DISH.name,
        qty=D("1"),
        price=DISH.price,
        tax_rate=DISH.tax_rate,
        check_id=check_id,
        station_id=demo.KITCHEN,
        created_at=opened,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        sent_at=sent_at,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    sent = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.sent,
        at=sent_at,
        by=demo.ANA,
        device_id=demo.DEVICE_2,
        data={"station_id": str(demo.KITCHEN), "line_ids": [str(line.id)]},
    )
    moved = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_moved,
        at=sent_at + dt.timedelta(minutes=1),
        by=demo.CHUY,
        device_id=demo.DEVICE_2,
        data={
            "line_id": str(line.id),
            "from_station_id": str(demo.KITCHEN),
            "to_station_id": to_station,
        },
    )
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="C-1811",
            channel=p.OrderChannel.counter,
            status=p.OrderStatus.open,
            opened_at=opened,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=moved.at,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            events=[sent, moved],
            totals=ZERO,
        )
    )


def _push(order: p.Order) -> PushResponse:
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
    return PushResponse.model_validate(answer.json())


def test_a_dish_moved_to_barra_is_stored_and_the_other_tablets_get_the_move() -> None:
    where = {"location_id": str(demo.LOC)}
    cursor = PosSnapshot.model_validate(client.get("/v1/pos/snapshot", params=where).json()).cursor
    order = _order(str(demo.BAR))
    (result,) = _push(order).results
    assert (result.outcome, result.flags) == (PushOutcome.applied, [])
    pulled = PullResponse.model_validate(
        client.get("/v1/pos/sync/pull", params={**where, "cursor": cursor}).json()
    )
    mine = next(o for o in pulled.changes.orders if o.id == order.id)
    (move,) = [e for e in mine.events if e.kind == p.OrderEventKind.kitchen_moved]
    assert move.by == demo.CHUY
    assert move.data["to_station_id"] == str(demo.BAR)
    # The line is not rewritten: it keeps its station and its sent time.
    assert mine.lines[0].station_id == demo.KITCHEN
    assert mine.lines[0].sent_at == order.lines[0].sent_at


def test_a_move_to_a_station_the_location_does_not_have_is_stored_and_flagged() -> None:
    for target in (str(UUID(int=9)), str(demo.BAR).upper()):
        (result,) = _push(_order(target)).results
        assert (result.outcome, result.flags) == (PushOutcome.applied, [p.SyncFlag.sync_conflict])
