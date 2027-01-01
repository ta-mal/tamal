"""#1757 (proposed, recommended default "ventas-hoy"; waiter loop r36) in the mock: a manager's
"Ventas de hoy" (`GET /v1/reports/sales`, `group_by` `hour` or `staff`, no dates).

The server decides who is told (`reports.read`: a manager's PIN session yes, a cashier's or a
waiter's no) and which day "today" is: the location's business day by the server's clock (05:00
cutoff), never one a tablet sends. The bills are the ones pushed; each test uses a day of its own
in the past, so other tests' bills (today's) are never in its sums."""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_staff_today_1736 import _bearer, _pin_token

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesReport
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo, routes_erp
from tamal_mock_api.app import app
from tamal_pos_core.context import business_date

client = TestClient(app)
PATH = "/v1/reports/sales"
ZONE = demo.TZ


def _local(day: dt.date, hour: int, minute: int = 0) -> dt.datetime:
    return dt.datetime.combine(day, dt.time(hour, minute), ZONE).astimezone(dt.UTC)


def _day_of(at: dt.datetime) -> dt.date:
    here = demo.LOCATION
    return business_date(at, here.timezone, here.business_day_cutoff)


def _bill(who: UUID, opened: dt.datetime, closed: dt.datetime, *, tip: int = 0) -> p.Order:
    """`who`'s table: two P001, paid by card into the demo shift with `tip`, closed at `closed`.
    Dated by the location's cutoff, as a tablet dates it and the real server checks."""
    check_id = uuid4()
    item = demo.ITEM[demo.item_id("P001")]
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    line = p.OrderLine(
        id=uuid4(), menu_item_id=item.id, name=item.name, qty=D("2"), price=item.price,
        tax_rate=item.tax_rate, check_id=check_id, created_at=opened, created_by=who,
        device_id=demo.DEVICE_2, amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )  # fmt: skip
    head: dict[str, Any] = {
        "id": uuid4(), "location_id": demo.LOC, "business_date": _day_of(opened), "folio": "V-1757",
        "channel": p.OrderChannel.dine_in, "status": p.OrderStatus.open, "opened_at": opened,
        "opened_by": who, "assigned_to": who, "device_id": demo.DEVICE_2, "updated_at": opened,
        "checks": [p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=zero)],
        "lines": [line], "totals": zero,
    }  # fmt: skip
    priced = compute_order(p.Order.model_validate(head))
    pay = p.Payment(
        id=uuid4(), check_id=check_id, shift_id=demo.SHIFT, method=p.PaymentMethod.card,
        amount=priced.totals.total, tip=tip, created_at=closed, created_by=who,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=closed, by=who, device_id=demo.DEVICE_2
    )
    done = {"payments": [pay], "events": [closing], "status": p.OrderStatus.closed,
            "closed_at": closed, "updated_at": closed}  # fmt: skip
    return compute_order(priced.model_copy(update=done))


def _push(*orders: p.Order) -> None:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json(list(orders)),
    )
    sent = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert sent.status_code == 200, sent.text


@pytest.fixture
def night(monkeypatch: pytest.MonkeyPatch) -> Iterator[dt.date]:
    """The server's clock at 11 p.m. of a day of this test's own (2026-03-10)."""
    day = dt.date(2026, 3, 10)
    monkeypatch.setattr(routes_erp, "_now", lambda: _local(day, 23, 2))
    yield day


def _report(token: str, **query: str) -> SalesReport:
    answer = client.get(PATH, params=query, headers=_bearer(token))
    assert answer.status_code == 200, answer.text
    return SalesReport.model_validate(answer.json())


def test_a_manager_sees_today_s_total_by_hour_and_by_waiter_with_tips(night: dt.date) -> None:
    anas = _bill(demo.ANA, _local(night, 20), _local(night, 20, 40), tip=3000)
    betos = _bill(demo.BETO, _local(night, 22), _local(night, 22, 30))
    _push(anas, betos)
    manager = _pin_token(demo.MARISOL)
    by_hour = _report(manager, group_by="hour")
    assert (by_hour.start, by_hour.end) == (night, night)
    assert [(r.label, r.net_sales, r.tickets) for r in by_hour.rows] == [
        ("20:00", anas.totals.total, 1),
        ("22:00", betos.totals.total, 1),
    ]
    assert (by_hour.total.net_sales, by_hour.total.tickets, by_hour.total.tips) == (
        anas.totals.total + betos.totals.total,
        2,
        3000,
    )
    by_staff = _report(manager, group_by="staff")
    assert [(r.key, r.label, r.net_sales, r.tickets, r.tips) for r in by_staff.rows] == [
        (str(demo.ANA), "Ana", anas.totals.total, 1, 3000),
        (str(demo.BETO), "Beto", betos.totals.total, 1, 0),
    ]


def test_today_is_the_server_s_business_day_and_a_tablet_s_dates_are_not_needed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A bill opened at 1:30 a.m. is the evening before's (the cutoff is 05:00, the device dated
    it so too); one opened at 4 a.m. the day before belongs to the day before that. The tablet
    sends no date: the server's clock says which business day it is now."""
    day = dt.date(2026, 3, 17)
    monkeypatch.setattr(routes_erp, "_now", lambda: _local(day + dt.timedelta(days=1), 2))
    after_midnight = _bill(demo.ANA, _local(day + dt.timedelta(days=1), 1, 30),
                           _local(day + dt.timedelta(days=1), 1, 50))  # fmt: skip
    before_cutoff = _bill(demo.BETO, _local(day, 4), _local(day, 4, 20))
    _push(after_midnight, before_cutoff)
    report = _report(_pin_token(demo.MARISOL), group_by="hour")
    assert (report.start, report.end) == (day, day)
    assert [r.key for r in report.rows] == ["2026-03-18T01:00"]
    assert report.total.net_sales == after_midnight.totals.total
    asked = _report(_pin_token(demo.MARISOL), group_by="hour", start=str(day), end=str(day))
    assert asked.total == report.total


def test_a_cashier_or_a_waiter_is_refused_and_sees_no_figure() -> None:
    for who in (demo.BETO, demo.ANA):  # cashier, waiter
        answer = client.get(PATH, params={"group_by": "staff"}, headers=_bearer(_pin_token(who)))
        assert answer.status_code == 403, (who, answer.text)
        assert "net_sales" not in answer.text
    for role in ("cashier", "waiter"):
        answer = client.get(PATH, params={"group_by": "hour"}, headers=_bearer(f"mock-{role}"))
        assert answer.status_code == 403, role


def test_one_date_without_the_other_is_refused() -> None:
    manager = _bearer(_pin_token(demo.MARISOL))
    answer = client.get(PATH, params={"group_by": "hour", "start": "2026-03-10"}, headers=manager)
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["details"] == [{"field": "end", "message": "refused"}]


def test_refund_of_an_earlier_card_sale_in_reports_and_on_an_installed_tablet() -> None:
    day = dt.date(2026, 3, 24)
    later = day + dt.timedelta(days=1)
    doc = _bill(demo.ANA, _local(day, 16), _local(day, 17))
    price = doc.lines[0].price
    data = p.DishRefundData(
        payment_id=doc.payments[0].id,
        shift_id=demo.SHIFT,
        items=[p.RefundItem(line_id=doc.lines[0].id, qty=D(1))],
        amount=price,
        tip=0,
        cycle=0,
    )
    refund = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.dish_refunded,
        at=_local(later, 13),
        by=demo.ANA,
        device_id=demo.DEVICE_2,
        data=data.model_dump(mode="json"),
    )
    _push(doc.model_copy(update={"events": [*doc.events, refund], "updated_at": refund.at}))
    manager = _pin_token(demo.MARISOL)
    before = {"start": str(day), "end": str(day)}
    today = {"start": str(later), "end": str(later)}
    legacy = _report(manager, group_by="item", **before)
    assert [(r.units, r.net_sales) for r in legacy.rows] == [(D(1), price)]
    assert _report(manager, group_by="item", **today).rows == []
    for group in ("hour", "staff", "payment_method", "item"):
        query = {"group_by": group}
        if group == "item":
            query["item_refunds_by_date"] = "true"
        old = _report(manager, **query, **before)
        assert (old.total.net_sales, old.total.dish_refunds) == (2 * price, 0)
        now = _report(manager, **query, **today)
        assert [(r.net_sales, r.dish_refunds) for r in now.rows] == [(0, price)]
        assert now.total.dish_refunds == price
        if group == "payment_method":
            assert now.rows[0].label == "Tarjeta"


def test_payment_method_enforces_access() -> None:
    query = {"group_by": "payment_method"}
    manager = _bearer(_pin_token(demo.MARISOL))
    assert client.get(PATH, params=query, headers=_bearer(_pin_token(demo.ANA))).status_code == 403
    assert (
        client.get(PATH, params={**query, "location_id": str(uuid4())}, headers=manager).status_code
        == 404
    )


@pytest.mark.parametrize("group", ["hour", "staff", "item", "payment_method"])
def test_sales_accepts_one_to_seven_business_days_in_order(group: str) -> None:
    manager = _bearer(_pin_token(demo.MARISOL))
    query = {"group_by": group, "start": "2026-03-02"}
    for end in ("2026-03-02", "2026-03-08"):
        answer = client.get(PATH, params=query | {"end": end}, headers=manager)
        assert answer.status_code == 200, answer.text
    for end in ("2026-03-01", "2026-03-09"):
        answer = client.get(PATH, params=query | {"end": end}, headers=manager)
        assert answer.status_code == 422, answer.text
        error = answer.json()["error"]
        assert error["code"] == "validation_error"
        assert error["message"] == "The days must be in order and at most 7."
        assert error["message_es"] == "Pide de 1 a 7 días, la fecha final después de la inicial."
        assert error["details"] == [{"field": "end", "message": "refused"}]


@pytest.mark.parametrize("group", ["category", "channel"])
def test_sales_refuses_unsupported_groupings(group: str) -> None:
    manager = _bearer(_pin_token(demo.MARISOL))
    answer = client.get(PATH, params={"group_by": group}, headers=manager)
    assert answer.status_code == 422, answer.text
    assert answer.json()["error"]["details"] == [{"field": "group_by", "message": "refused"}]


def test_by_day_each_row_is_that_day_alone_and_up_to_366_days(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """TM-2238: a row per business date, days with nothing too."""
    first = dt.date(2026, 3, 3)
    after = first + dt.timedelta(days=2)
    _push(
        _bill(demo.ANA, _local(first, 16), _local(first, 17), tip=500),
        _bill(demo.BETO, _local(after + dt.timedelta(days=1), 0, 30),
              _local(after + dt.timedelta(days=1), 1)),  # after midnight: still `after`
    )  # fmt: skip
    manager = _pin_token(demo.MARISOL)
    report = _report(manager, group_by="day", start=str(first), end=str(after))
    assert [r.key for r in report.rows] == [str(first + dt.timedelta(days=i)) for i in range(3)]
    for row in report.rows:
        alone = _report(manager, group_by="hour", start=row.key, end=row.key).total
        assert row == alone.model_copy(update={"key": row.key, "label": row.key})
    assert [r.tickets for r in report.rows] == [1, 0, 1]

    ask = {"group_by": "day", "end": str(after)}
    for days, status in ((366, 200), (367, 422)):
        start = after - dt.timedelta(days=days - 1)
        answer = client.get(PATH, params=ask | {"start": str(start)}, headers=_bearer(manager))
        assert answer.status_code == status, answer.text
    assert "1 a 366" in answer.json()["error"]["message_es"]
