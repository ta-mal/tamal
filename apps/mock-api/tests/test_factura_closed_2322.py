"""TM-2322 (waiter loop r167, proposed, recommended default): a guest asks for a factura after the
table closed. The request is its own record (#1904), so the server takes it for a closed order,
a reopened one and a paid one alike, with no PIN and no reopen. Fake RFCs only."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts.factura import FacturaRequest
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
NOW = dt.datetime.now(dt.UTC)


def _closed_order() -> Any:
    found = [
        o
        for _, o in STATE.orders.values()
        if o.location_id == demo.LOC and o.status == "closed" and o.closed_at is not None
    ]
    assert found, "the demo restaurant has a closed bill"
    return found[0]


def _put(request_id: UUID, order_id: UUID, check_id: UUID | None) -> Any:
    return client.put(
        f"/v1/pos/factura-requests/{request_id}",
        json={
            "order_id": str(order_id),
            "check_id": None if check_id is None else str(check_id),
            "rfc": "TACO900101AB1",
            "email": "ana@correo.example",
            "requested_at": NOW.isoformat(),
            "requested_by": str(demo.ANA),
        },
    )


def _pending() -> list[FacturaRequest]:
    answer = client.get(
        "/v1/factura-requests",
        params={"limit": 200},
        headers={"Authorization": "Bearer mock-manager"},
    )
    assert answer.status_code == 200, answer.text
    return [FacturaRequest.model_validate(x) for x in answer.json()["items"]]


def test_a_closed_bill_takes_a_factura_request_with_no_flags_and_lists_it_as_pending() -> None:
    order = _closed_order()
    rid = uuid4()
    answer = _put(rid, order.id, order.checks[0].id)
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"id": str(rid), "outcome": "applied", "flags": []}
    row = next(x for x in _pending() if x.id == rid)
    assert (row.folio, row.table_label) == (order.folio, order.table_label)
    assert row.total == order.checks[0].totals.total


def test_the_same_request_sent_again_for_a_closed_bill_is_unchanged() -> None:
    order = _closed_order()
    rid = uuid4()
    assert _put(rid, order.id, None).json()["outcome"] == "applied"
    assert _put(rid, order.id, None).json()["outcome"] == "unchanged"
