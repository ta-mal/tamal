"""#462: the mock checks an item marked "sold by weight" as the real push does: any quantity, its
price per kilo still compared with the menu's. Marking it goes through the same `PATCH` the back
office uses."""

import datetime as dt
from decimal import Decimal as D
from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
ITEM = demo.ITEM[demo.item_id("P001")]


def _weighed(price_delta: int = 0) -> p.Order:
    """A new order whose one line is 0.35 of the item, at its menu price plus `price_delta`."""
    check, now = uuid4(), dt.datetime.now(dt.UTC)
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    line = p.OrderLine(
        id=uuid4(), menu_item_id=ITEM.id, name=ITEM.name, qty=D("0.35"),
        price=ITEM.price + price_delta, tax_rate=ITEM.tax_rate, check_id=check, created_at=now,
        created_by=demo.ANA, device_id=demo.DEVICE_2,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )  # fmt: skip
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="C-0462",
            channel=p.OrderChannel.counter,
            status=p.OrderStatus.open,
            opened_at=now,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now,
            checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=zero)],
            lines=[line],
            totals=zero,
        )
    )


def _flags(order: p.Order) -> list[p.SyncFlag]:
    body = PushRequest(
        device_id=demo.DEVICE_2, location_id=demo.LOC, sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )  # fmt: skip
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    result = PushResponse.model_validate(answer.json()).results[0]
    assert result.outcome == PushOutcome.applied
    return result.flags


def test_a_fraction_is_held_until_the_item_is_marked_sold_by_weight() -> None:
    assert _flags(_weighed()) == [p.SyncFlag.price_changed]
    marked = client.patch(f"/v1/menu/items/{ITEM.id}", json={"sold_by_weight": True})
    assert marked.status_code == 200 and marked.json()["sold_by_weight"] is True
    try:
        assert _flags(_weighed()) == []
        assert _flags(_weighed(price_delta=-100)) == [p.SyncFlag.price_changed]
    finally:  # put it back, so the other tests see the demo's menu
        client.patch(f"/v1/menu/items/{ITEM.id}", json={"sold_by_weight": False})
