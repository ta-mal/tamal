"""#870: what the pay-at-table mock tests share. Each test opens its own order on its own table
and gets that table's token, so no test depends on what another touched (the mock never
resets)."""

import datetime as dt
import json
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
LOC = str(demo.LOC)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
Response = Any  # the test client's answer


def line(
    item_key: str, qty: str, check_id: UUID, when: dt.datetime, note: str | None = None
) -> p.OrderLine:
    item = demo.ITEM[demo.item_id(item_key)]
    return p.OrderLine(
        id=uuid4(),
        menu_item_id=item.id,
        name=item.name,
        qty=D(qty),
        price=item.price,
        tax_rate=item.tax_rate,
        check_id=check_id,
        created_at=when,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        note=note,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )


def new_order(table_id: UUID, checks: int = 1) -> p.Order:
    now = dt.datetime.now(dt.UTC)
    ids = [uuid4() for _ in range(checks)]
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="Q-0001",
            channel=p.OrderChannel.dine_in,
            table_id=table_id,
            table_label="QR",
            status=p.OrderStatus.open,
            split_mode=p.SplitMode.by_item if checks > 1 else p.SplitMode.none,
            opened_at=now,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now,
            checks=[
                p.Check(id=c, seq=n, status=p.CheckStatus.open, totals=ZERO)
                for n, c in enumerate(ids, start=1)
            ],
            lines=[line("P001", "2", c, now, note="sin cebolla, para Ana") for c in ids],
            totals=ZERO,
        )
    )


def push(*orders: p.Order) -> PushResponse:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json(orders),
    )
    response = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 200, response.text
    return PushResponse.model_validate(response.json())


def new_token(table_id: UUID) -> str:
    made = client.post(f"/v1/locations/{LOC}/tables/{table_id}/pay-token")
    assert made.status_code == 201, made.text
    token: str = made.json()["token"]
    return token


def open_table(checks: int = 1) -> tuple[p.Order, str]:
    """An order pushed on a table of its own, and the table's token."""
    order = new_order(uuid4(), checks)
    push(order)
    assert order.table_id is not None
    return order, new_token(order.table_id)


def guest(token: str) -> dict[str, str]:
    return {"Tamal-Table-Token": token}


def bill(token: str) -> Response:
    return client.get("/v1/guest/bill", headers=guest(token))


def start(token: str, check_id: UUID, tip: int = 0, key: str | None = None) -> Response:
    return client.post(
        "/v1/guest/checkouts",
        json={"check_id": str(check_id), "tip": tip},
        headers={**guest(token), "Idempotency-Key": key or str(uuid4())},
    )


def settle(checkout_id: str, outcome: str) -> Response:
    """The mock's stand-in for the provider: what its webhook would have said."""
    return client.post(f"/mock/qr-checkouts/{checkout_id}/{outcome}")


def stored(order_id: UUID) -> p.Order:
    return p.Order.model_validate(client.get(f"/v1/orders/{order_id}").json())


def keys(value: Any) -> set[str]:
    """Every key anywhere in a JSON answer."""
    found: set[str] = set()
    if isinstance(value, dict):
        for key, inner in value.items():
            found |= {key} | keys(inner)
    elif isinstance(value, list):
        for inner in value:
            found |= keys(inner)
    return found


def text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)
