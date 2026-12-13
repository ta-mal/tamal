"""Contract v0.9 in the mock (#358, #359): the shift report counts a sale in one shift and lists
the location's payments that name no shift of the location; the order list filters by table."""

from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.common import Page
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import _STAFF_NAMES, STATE, PosState
from tamal_pos_core.shift_report import shift_report

client = TestClient(app)


def _orders(**params: str) -> list[p.OrderSummary]:
    answer = client.get("/v1/orders", params=params)
    assert answer.status_code == 200, answer.text
    return Page[p.OrderSummary].model_validate(answer.json()).items


def test_the_order_list_filters_by_table() -> None:
    table = demo.OPEN_ORDER.table_id
    assert table is not None
    at_table = {o.id for o in _orders(table_id=str(table), limit="200")}
    expected = {o.id for _, o in STATE.orders.values() if o.table_id == table}
    assert demo.OPEN_ORDER.id in at_table and at_table == expected
    assert len({o.id for o in _orders(limit="200")}) > len(at_table)  # the filter narrows
    assert _orders(table_id=str(uuid4())) == []


def test_the_mock_report_is_the_pos_core_sum_with_every_shift() -> None:
    state = PosState()
    shift = state.shifts[demo.SHIFT][1]
    ours = shift_report(
        shift,
        [o for _, o in state.orders.values()],
        [m for _, m in state.cash.values()],
        location_name=state.location[1].name,
        names=_STAFF_NAMES,
        shifts=[s for _, s in state.shifts.values()],
    )
    assert state.shift_report(demo.SHIFT) == ours
    assert ours.stray_payments == []
    assert (ours.paid_not_in_sales, ours.sales_paid_elsewhere) == (0, 0)


def test_the_report_route_carries_the_v0_9_fields() -> None:
    answer = client.get(f"/v1/shifts/{demo.SHIFT}")
    assert answer.status_code == 200, answer.text
    report = p.ShiftReport.model_validate(answer.json())
    # other tests push into the mock's one STATE: the route answers what it holds now
    assert report == STATE.shift_report(demo.SHIFT)
    assert {"stray_payments", "paid_not_in_sales", "sales_paid_elsewhere"} <= answer.json().keys()
