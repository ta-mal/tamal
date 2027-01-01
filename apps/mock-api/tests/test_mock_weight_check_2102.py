"""TM-2102 (proposed, recommended default): the mock flags a line sold by weight past 5 kg or
$2,000.00 `weight_check`, as the real push does, and stores it: never refused. The manager finds
it in the order list's `flagged=true`."""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal as D
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.common import Page
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
ITEM = demo.ITEM[demo.item_id("P001")]
URL = f"/v1/menu/items/{ITEM.id}"


@pytest.fixture(autouse=True)
def weighed_item() -> Iterator[None]:
    """Marks the demo's item sold by weight through the back office's `PATCH`, and puts the
    demo's menu back after (as `test_mock_weight.py`: `test_mock_api.py` reads its version)."""
    STATE.menu.clear()
    assert client.patch(URL, json={"sold_by_weight": True}).status_code == 200
    try:
        yield
    finally:
        client.patch(URL, json={"sold_by_weight": False})
        STATE.menu.clear()


def _weighed(qty: str) -> p.Order:
    check, now = uuid4(), dt.datetime.now(dt.UTC)
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    line = p.OrderLine(
        id=uuid4(), menu_item_id=ITEM.id, name=ITEM.name, qty=D(qty), sold_by_weight=True,
        price=ITEM.price, tax_rate=ITEM.tax_rate, check_id=check, created_at=now,
        created_by=demo.ANA, device_id=demo.DEVICE_2,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )  # fmt: skip
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="C-2102",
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


def _push(order: p.Order) -> list[p.SyncFlag]:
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


def _listed(**params: str) -> dict[UUID, p.OrderSummary]:
    """Every page of `GET /v1/orders` with these filters."""
    found: dict[UUID, p.OrderSummary] = {}
    cursor: str | None = None
    while True:
        query = {**params, "limit": "200", **({"cursor": cursor} if cursor else {})}
        answer = client.get("/v1/orders", params=query)
        assert answer.status_code == 200, answer.text
        page = Page[p.OrderSummary].model_validate(answer.json())
        found |= {o.id: o for o in page.items}
        if page.next_cursor is None:
            return found
        cursor = page.next_cursor


def test_35_kilos_are_stored_flagged_and_listed_for_the_manager() -> None:
    slip = _weighed("35")
    assert _push(slip) == [p.SyncFlag.weight_check]
    assert STATE.orders[slip.id][1].flags == [p.SyncFlag.weight_check]
    assert [x.qty for x in STATE.orders[slip.id][1].lines] == [D("35")]
    flagged = _listed(flagged="true")
    assert flagged[slip.id].flags == [p.SyncFlag.weight_check]
    assert all(o.flags for o in flagged.values())
    assert slip.id not in _listed(flagged="false")


def test_a_normal_weight_is_stored_unflagged() -> None:
    plate = _weighed("0.35")
    assert _push(plate) == []
    assert plate.id not in _listed(flagged="true")
    assert plate.id in _listed(flagged="false")
