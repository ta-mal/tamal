"""#462: the mock checks an item marked "sold by weight" as the real push does: any quantity, its
price per kilo still compared with the menu's. Marking it goes through the same `PATCH` the back
office uses."""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal as D
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
ITEM = demo.ITEM[demo.item_id("P001")]


@pytest.fixture(autouse=True)
def demo_menu() -> Iterator[None]:
    """#501 item 2: these tests patch the demo's item, and each patch bumps its version, which
    `test_mock_api.py` reads (it expects the first patch to make version 2). Both start and end on
    the demo's menu, so the two files pass in either order."""
    STATE.menu.clear()
    yield
    STATE.menu.clear()


def _weighed(price_delta: int = 0, qty: str = "0.35") -> p.Order:
    """A new order whose one line is `qty` of the item, at its menu price plus `price_delta`."""
    check, now = uuid4(), dt.datetime.now(dt.UTC)
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    line = p.OrderLine(
        id=uuid4(), menu_item_id=ITEM.id, name=ITEM.name, qty=D(qty),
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


def test_a_dish_floor_holds_an_open_price_line_under_it_and_is_stored() -> None:
    """#750 (proposed): the same PATCH sets the floor; a line under it is held, never refused."""
    url = f"/v1/menu/items/{ITEM.id}"
    assert client.patch(url, json={"open_price": True}).status_code == 200
    try:
        assert _flags(_weighed(price_delta=-ITEM.price + 5000, qty="1")) == []
        set_ = client.patch(url, json={"min_price": 15000})
        assert set_.status_code == 200 and set_.json()["min_price"] == 15000
        assert _flags(_weighed(price_delta=-ITEM.price + 14999, qty="1")) == [
            p.SyncFlag.price_changed
        ]
        assert _flags(_weighed(price_delta=-ITEM.price + 15000, qty="1")) == []
        assert client.patch(url, json={"min_price": 0}).status_code == 422
        assert client.patch(url, json={"min_price": None}).json()["min_price"] is None
        assert _flags(_weighed(price_delta=-ITEM.price + 5000, qty="1")) == []
    finally:
        client.patch(url, json={"open_price": False, "min_price": None})


def test_a_minimum_weight_holds_a_plate_rung_as_one_gram() -> None:
    """#477 (proposed): the owner sets the least a plate weighs through the same `PATCH`."""
    url = f"/v1/menu/items/{ITEM.id}"
    assert client.patch(url, json={"sold_by_weight": True}).status_code == 200
    try:
        assert _flags(_weighed(qty="0.001")) == []  # no minimum set: the 1 g floor
        set_ = client.patch(url, json={"min_weight_kg": "0.1"})
        assert set_.status_code == 200 and set_.json()["min_weight_kg"] == "0.1"
        assert _flags(_weighed(qty="0.001")) == [p.SyncFlag.price_changed]
        assert _flags(_weighed(qty="0.1")) == []
        assert _flags(_weighed(qty="0.35")) == []
        assert client.patch(url, json={"min_weight_kg": "0.0001"}).status_code == 422
        cleared = client.patch(url, json={"min_weight_kg": None})
        assert cleared.json()["min_weight_kg"] is None
        assert _flags(_weighed(qty="0.001")) == []
    finally:
        client.patch(url, json={"sold_by_weight": False, "min_weight_kg": None})
