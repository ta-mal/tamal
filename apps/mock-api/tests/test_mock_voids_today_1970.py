"""#1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90) in the mock: a
manager's "Cancelaciones" in "Ventas de hoy" (`GET /v1/reports/voids`, no dates).

Ana rang two P001 and a P001 she then took off with Marisol named as allowing it, after the
kitchen got it; the bill was paid. The manager reads each void with the dish, the table, the
amount in centavos, who took it off, who allowed it and why, after the bill is paid; a cashier or
a waiter is refused and reads nothing. Each test uses a day of its own in the past."""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_sales_today_1757 import _day_of, _local, _push
from test_mock_staff_today_1736 import _bearer, _pin_token

from tamal_contracts import pos as p
from tamal_contracts.finance import VoidsReport
from tamal_contracts.money import compute_order
from tamal_mock_api import demo, routes_erp
from tamal_mock_api.app import app

client = TestClient(app)
PATH = "/v1/reports/voids"


def _line(check: UUID, who: UUID, qty: str, at: dt.datetime, **fields: Any) -> p.OrderLine:
    item = demo.ITEM[demo.item_id("P001")]
    return p.OrderLine(
        id=uuid4(), menu_item_id=item.id, name=item.name, qty=D(qty), price=item.price,
        tax_rate=item.tax_rate, check_id=check, created_at=at, created_by=who,
        device_id=demo.DEVICE_2, amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
        sent_at=at + dt.timedelta(minutes=1), **fields,
    )  # fmt: skip


def _mesa2(opened: dt.datetime, voided: dt.datetime, closed: dt.datetime) -> p.Order:
    """Ana's Mesa 2: two P001 kept, one P001 taken off at `voided` with Marisol named, paid at
    `closed` into the demo shift."""
    check = uuid4()
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    gone = p.LineVoid(
        at=voided, by=demo.ANA, authorized_by=demo.MARISOL, reason_code="error_captura",
        was_prepared=False,
    )  # fmt: skip
    lines = [_line(check, demo.ANA, "2", opened), _line(check, demo.ANA, "1", opened, void=gone)]
    head: dict[str, Any] = {
        "id": uuid4(), "location_id": demo.LOC, "business_date": _day_of(opened), "folio": "V-1970",
        "channel": p.OrderChannel.dine_in, "status": p.OrderStatus.open, "opened_at": opened,
        "opened_by": demo.ANA, "assigned_to": demo.ANA, "device_id": demo.DEVICE_2,
        "updated_at": voided, "table_label": "Mesa 2",
        "checks": [p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=zero)],
        "lines": lines, "totals": zero,
    }  # fmt: skip
    priced = compute_order(p.Order.model_validate(head))
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=demo.SHIFT, method=p.PaymentMethod.cash,
        amount=priced.totals.total, created_at=closed, created_by=demo.MARISOL,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=closed, by=demo.MARISOL,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    done = {"payments": [pay], "events": [closing], "status": p.OrderStatus.closed,
            "closed_at": closed, "updated_at": closed}  # fmt: skip
    return compute_order(priced.model_copy(update=done))


def test_a_manager_reads_each_void_after_the_bill_is_paid(monkeypatch: pytest.MonkeyPatch) -> None:
    day = dt.date(2026, 3, 24)
    monkeypatch.setattr(routes_erp, "_now", lambda: _local(day, 23, 30))
    mesa2 = _mesa2(_local(day, 19), _local(day, 19, 2), _local(day, 19, 40))
    _push(mesa2)
    answer = client.get(PATH, headers=_bearer(_pin_token(demo.MARISOL)))
    assert answer.status_code == 200, answer.text
    report = VoidsReport.model_validate(answer.json())
    price = demo.ITEM[demo.item_id("P001")].price
    assert (report.start, report.end, report.location_id) == (day, day, demo.LOC)
    assert (report.count, report.amount, report.items_omitted) == (1, price, 0)
    [row] = report.items
    assert (row.folio, row.table_label, row.qty, row.amount) == ("V-1970", "Mesa 2", D(1), price)
    assert (row.by, row.authorized_by, row.reason_code, row.was_prepared) == (
        demo.ANA, demo.MARISOL, "error_captura", False,
    )  # fmt: skip
    assert report.staff_names == {demo.ANA: "Ana", demo.MARISOL: "Marisol"}
    # the day's sales total counts the same voids
    sales = client.get("/v1/reports/sales", params={"group_by": "hour"},
                          headers=_bearer(_pin_token(demo.MARISOL)))  # fmt: skip
    assert (sales.json()["total"]["voids_count"], sales.json()["total"]["voids_amount"]) == (
        report.count,
        report.amount,
    )


def test_a_cashier_or_a_waiter_is_refused_and_reads_no_void() -> None:
    for who in (demo.BETO, demo.ANA):  # cashier, waiter
        answer = client.get(PATH, headers=_bearer(_pin_token(who)))
        assert answer.status_code == 403, (who, answer.text)
        assert "authorized_by" not in answer.text
    for role in ("cashier", "waiter"):
        answer = client.get(PATH, headers=_bearer(f"mock-{role}"))
        assert answer.status_code == 403, role


def test_one_date_without_the_other_or_another_location_is_refused() -> None:
    manager = _bearer(_pin_token(demo.MARISOL))
    answer = client.get(PATH, params={"start": "2026-03-10"}, headers=manager)
    assert answer.status_code == 422, answer.text
    other = client.get(PATH, params={"location_id": str(uuid4())}, headers=manager)
    assert other.status_code == 404, other.text
