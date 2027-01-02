"""#1994 (proposed, recommended default "fuga-gerente") in the mock: "Se fue sin pagar".

Ana's table owes two P001; $50.00 was paid by card into the demo shift and the guest left. A
manager's PIN closes the bill as a walkout (a `closed` and a `walked_out` event). Pushed to the
mock, it is stored closed with nothing to look at; the shift's report (`GET /v1/shifts/{id}`) and
the day's sales (`GET /v1/reports/sales`) count the $50.00 paid as the sale and list the rest
apart, never in `net_sales`. The day is the test's own (2026-03-31), so other tests' bills are
never in its sums; the shift report is compared before and after the push."""

import datetime as dt
from collections.abc import Iterator
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_sales_today_1757 import _bill, _local, _push
from test_mock_staff_today_1736 import _bearer, _pin_token

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesReport
from tamal_contracts.money import compute_order
from tamal_mock_api import demo, routes_erp
from tamal_mock_api.app import app

client = TestClient(app)
PAID = 5000


@pytest.fixture
def night(monkeypatch: pytest.MonkeyPatch) -> Iterator[dt.date]:
    """The server's clock at 11 p.m. of a day of this test's own."""
    # no other test's day (#1970's voids test took 2026-03-24)
    day = dt.date(2026, 3, 31)
    monkeypatch.setattr(routes_erp, "_now", lambda: _local(day, 23, 2))
    yield day


def _walked_out(day: dt.date) -> p.Order:
    """Ana's bill with only $50.00 of it paid, closed at 21:30 as a walkout Marisol allowed."""
    closed = _local(day, 21, 30)
    bill = _bill(demo.ANA, _local(day, 21), closed)
    paid = bill.payments[0].model_copy(update={"amount": PAID})
    walk = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.walked_out,
        at=closed, by=demo.ANA, authorized_by=demo.MARISOL, device_id=demo.DEVICE_2,
        data={"cycle": 0, "amount": bill.totals.total - PAID}, note="Se fue sin pagar",
    )  # fmt: skip
    done = compute_order(
        bill.model_copy(update={"payments": [paid], "events": [*bill.events, walk]})
    )
    assert done.totals.due == bill.totals.total - PAID > 0
    return done


def _shift(token: str) -> p.ShiftReport:
    got = client.get(f"/v1/shifts/{demo.SHIFT}", headers=_bearer(token))
    assert got.status_code == 200, got.text
    return p.ShiftReport.model_validate(got.json())


def test_a_walkout_counts_only_what_was_paid_and_is_listed_apart(night: dt.date) -> None:
    manager = _pin_token(demo.MARISOL)
    before = _shift(manager)
    bill = _walked_out(night)
    walked = bill.totals.due
    _push(bill)

    after = _shift(manager)
    assert after.net_sales - before.net_sales == PAID  # the rest is no sale
    assert after.walkouts_count - before.walkouts_count == 1
    assert after.walkouts_amount - before.walkouts_amount == walked
    (row,) = [r for r in after.walkout_items if r.order_id == bill.id]
    assert (row.amount, row.paid, row.authorized_by) == (walked, PAID, demo.MARISOL)
    assert {row.waiter_id, demo.MARISOL} <= set(after.staff_names)

    got = client.get("/v1/reports/sales", params={"group_by": "hour"}, headers=_bearer(manager))
    assert got.status_code == 200, got.text
    total = SalesReport.model_validate(got.json()).total
    assert (total.net_sales, total.tickets) == (PAID, 1)
    assert (total.walkouts_count, total.walkouts_amount) == (1, walked)
