"""#1250: "Los meseros pueden cobrar". A location setting, off to begin with: the mock holds a
waiter's payment (`permission_missing`, stored, never refused) until the location turns it on;
then she holds `pos.pay` and only that. Her cash is in the cashier's open shift, and the corte
lists it as a hand-in naming her."""

import datetime as dt
from decimal import Decimal as D
from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
URL = f"/v1/locations/{demo.LOC}"


def _waiter_order() -> p.Order:
    """Ana opens a counter order on the second device and takes cash for it, into the open
    shift the cashier (Beto) opened on the first device."""
    check_id = uuid4()
    now = dt.datetime.now(dt.UTC)
    item = demo.ITEM[demo.item_id("P001")]
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    line = p.OrderLine(
        id=uuid4(), menu_item_id=item.id, name=item.name, qty=D("3"), price=item.price,
        tax_rate=item.tax_rate, check_id=check_id, created_at=now, created_by=demo.ANA,
        device_id=demo.DEVICE_2, amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )  # fmt: skip
    priced = compute_order(
        p.Order(
            id=uuid4(), location_id=demo.LOC, business_date=demo.TODAY, folio="C-1250",
            channel=p.OrderChannel.counter, status=p.OrderStatus.open, opened_at=now,
            opened_by=demo.ANA, assigned_to=demo.ANA, device_id=demo.DEVICE_2, updated_at=now,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=zero)],
            lines=[line], totals=zero,
        )
    )  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check_id, shift_id=demo.SHIFT, method=p.PaymentMethod.cash,
        amount=priced.totals.total, created_at=now, created_by=demo.ANA, device_id=demo.DEVICE_2,
    )  # fmt: skip
    return compute_order(priced.model_copy(update={"payments": [pay]}))


def _push(order: p.Order) -> PushResponse:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )
    response = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 200, response.text
    return PushResponse.model_validate(response.json())


def test_the_demo_location_starts_with_waiters_not_collecting() -> None:
    assert client.get(URL).json()["waiters_collect"] is False


def test_a_waiters_payment_is_held_until_the_location_lets_her_collect() -> None:
    held = _push(_waiter_order())
    assert p.SyncFlag.permission_missing in held.results[0].flags
    try:
        assert client.patch(URL, json={"waiters_collect": True}).status_code == 200
        snap = client.get("/v1/pos/snapshot", params={"location_id": str(demo.LOC)}).json()
        assert snap["location"]["waiters_collect"] is True
        assert _push(_waiter_order()).results[0].flags == []
    finally:
        client.patch(URL, json={"waiters_collect": False})
    assert client.get(URL).json()["waiters_collect"] is False
