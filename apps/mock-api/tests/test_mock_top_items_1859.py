"""#1859 (proposed, recommended default "mas-vendido"; waiter loop r59) in the mock: "Lo más
vendido hoy" on a manager's "Ventas de hoy" (`GET /v1/reports/sales`, `group_by` `item`, no dates).

The dishes are worked out from the bills pushed (no canned list): who may read them is the
server's call (`reports.read`, as the rest of "Ventas de hoy"), and so is which day "today" is
(the server's clock, the 05:00 cutoff). Each test uses a day of its own in the past, so other
tests' bills are never in its sums."""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_sales_today_1757 import _day_of, _local, _push
from test_mock_staff_today_1736 import _bearer, _pin_token

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesReport
from tamal_contracts.money import compute_order
from tamal_mock_api import demo, routes_erp
from tamal_mock_api.app import app

client = TestClient(app)
PATH = "/v1/reports/sales"
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _bill(who: UUID, opened: dt.datetime, dishes: list[tuple[str, str]]) -> p.Order:
    """`who`'s table: `dishes` (menu code, quantity), paid by card 20 minutes after `opened` and
    closed then, dated by the location's cutoff as a tablet dates it."""
    check_id = uuid4()
    lines = []
    for code, qty in dishes:
        item = demo.ITEM[demo.item_id(code)]
        lines.append(p.OrderLine(
            id=uuid4(), menu_item_id=item.id, name=item.name, qty=D(qty), price=item.price,
            tax_rate=item.tax_rate, check_id=check_id, created_at=opened, created_by=who,
            device_id=demo.DEVICE_2, amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
        ))  # fmt: skip
    head: dict[str, Any] = {
        "id": uuid4(), "location_id": demo.LOC, "business_date": _day_of(opened), "folio": "V-1859",
        "channel": p.OrderChannel.dine_in, "status": p.OrderStatus.open, "opened_at": opened,
        "opened_by": who, "assigned_to": who, "device_id": demo.DEVICE_2, "updated_at": opened,
        "checks": [p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
        "lines": lines, "totals": ZERO,
    }  # fmt: skip
    priced = compute_order(p.Order.model_validate(head))
    closed = opened + dt.timedelta(minutes=20)
    pay = p.Payment(
        id=uuid4(), check_id=check_id, shift_id=demo.SHIFT, method=p.PaymentMethod.card,
        amount=priced.totals.total, tip=0, created_at=closed, created_by=who,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=closed, by=who, device_id=demo.DEVICE_2
    )
    done = {"payments": [pay], "events": [closing], "status": p.OrderStatus.closed,
            "closed_at": closed, "updated_at": closed}  # fmt: skip
    return compute_order(priced.model_copy(update=done))


def _report(token: str, **query: str) -> SalesReport:
    answer = client.get(PATH, params=query, headers=_bearer(token))
    assert answer.status_code == 200, answer.text
    return SalesReport.model_validate(answer.json())


def test_the_dishes_are_the_day_s_bills_most_units_first_and_add_up_to_the_total(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    day = dt.date(2026, 4, 7)
    monkeypatch.setattr(routes_erp, "_now", lambda: _local(day, 22))
    a = _bill(demo.ANA, _local(day, 20), [("P001", "2"), ("P002", "1")])
    b = _bill(demo.BETO, _local(day, 21), [("P002", "1"), ("P003", "3")])
    _push(a, b)
    report = _report(_pin_token(demo.MARISOL), group_by="item")
    assert (report.start, report.end, report.group_by.value) == (day, day, "item")
    units = [(r.key, r.units) for r in report.rows]
    assert units[0] == (str(demo.item_id("P003")), D("3"))
    assert sorted(units[1:]) == sorted(
        [(str(demo.item_id("P001")), D("2")), (str(demo.item_id("P002")), D("2"))]
    )
    keys = [(-(r.units or 0), -r.net_sales) for r in report.rows]
    assert keys == sorted(keys)
    assert all(r.label == demo.ITEM[UUID(r.key)].name for r in report.rows)
    assert report.total.net_sales == a.totals.total + b.totals.total
    assert sum(r.net_sales for r in report.rows) == report.total.net_sales
    assert report.total.dish_refunds == 0
    assert _report(_pin_token(demo.MARISOL), group_by="hour").total.net_sales == (
        report.total.net_sales
    )


def test_a_sale_before_the_cutoff_is_yesterday_s(monkeypatch: pytest.MonkeyPatch) -> None:
    """At 2 a.m. it is still the evening's day: a bill opened at 1:30 a.m. counts, one opened at
    4 a.m. the day before belongs to the day before that."""
    day = dt.date(2026, 4, 14)
    after = day + dt.timedelta(days=1)
    monkeypatch.setattr(routes_erp, "_now", lambda: _local(after, 2))
    _push(
        _bill(demo.ANA, _local(after, 1, 30), [("P004", "2")]),
        _bill(demo.BETO, _local(day, 4), [("P005", "1")]),
    )
    report = _report(_pin_token(demo.MARISOL), group_by="item")
    assert (report.start, report.end) == (day, day)
    assert [(r.key, r.units) for r in report.rows] == [(str(demo.item_id("P004")), D("2"))]


def test_a_waiter_or_a_cashier_is_refused_the_dishes() -> None:
    for who in (demo.ANA, demo.BETO):  # waiter, cashier
        answer = client.get(PATH, params={"group_by": "item"}, headers=_bearer(_pin_token(who)))
        assert answer.status_code == 403, (who, answer.text)
        assert "net_sales" not in answer.text
    # the manager's own PIN session reads the day's bills, not a canned list
    report = _report(_pin_token(demo.MARISOL), group_by="item", start="2026-04-21",
                     end="2026-04-21")  # fmt: skip
    assert (report.rows, report.total.net_sales, report.total.dish_refunds) == ([], 0, 0)
