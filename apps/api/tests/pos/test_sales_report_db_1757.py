"""#1757 (proposed, recommended default "ventas-hoy"; waiter loop r36) against the database.

`GET /v1/reports/sales` with `group_by` `hour` or `staff` gives a manager the business day's
sales so far ("Ventas de hoy" on the tablet): the total, each hour's bills and each waiter's
sales and tips, in centavos. The server decides who is told (`reports.read`: a manager's PIN
session yes, a cashier's or a waiter's `403`) and which day "today" is: its own clock with the
location's cutoff, and each bill's `business_date` as the server set it at the push, never the
tablet's. On a day one shift sold, the total is that shift's corte (`GET /v1/shifts/{id}`)."""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pin_session_rig import Pins, account, error, pin_rig
from push_rig import T0, Rig, at
from route_rig import auth, seal_pins
from sales_rig import edited
from shift_rig import a_shift
from test_qr_hold_repush_db import knows_qr  # noqa: F401 (fixture)

from mermia_api.v1 import sales_report as route
from tamal_contracts import pos as p
from tamal_contracts.finance import SalesReport
from tamal_contracts.sync import PushOutcome
from tamal_pos_core.context import business_date

pytestmark = pytest.mark.db

PATH = "/v1/reports/sales"


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as made:
        yield made


def _day(rig: Rig) -> dt.date:
    """The business day of `T0` at the rig's location (its time zone and cutoff)."""
    row = rig.conn.execute(
        "select timezone, business_day_cutoff from public.location where id = %s",
        (rig.here,),
    ).fetchone()
    rig.conn.commit()
    assert row is not None
    return business_date(T0, str(row[0]), row[1])


def _sold(rig: Rig, device: UUID, waiter: UUID, cashier: UUID, shift: UUID, price: int, *,
          minute: float, tip: int = 0, dated: dt.date | None = None) -> p.Order:  # fmt: skip
    """`waiter`'s table opened at `at(minute)` on `device`, paid by `cashier` into `shift` 20
    minutes later with `tip` and closed then; the tablet dates it `dated` (else `T0`'s day)."""
    check = uuid4()
    one = rig.line(device, check, waiter, price=price, t=minute)
    header: dict[str, Any] = {"opened_at": at(minute), "business_date": dated or T0.date()}
    order = rig.order(device, waiter, [one], check=check, t=minute, **header)
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.card,
        amount=order.totals.total, tip=tip, created_at=at(minute + 20), created_by=cashier,
        device_id=device,
    )  # fmt: skip
    return edited(
        order,
        payments=[pay],
        status=p.OrderStatus.closed,
        closed_at=at(minute + 20),
        updated_at=at(minute + 20),
    )


def _push(rig: Rig, device: UUID, orders: list[p.Order], shifts: list[p.Shift]) -> None:
    """The rig's own push, before `pin_rig` seals the PIN keys the way the routes read them (the
    rig's push opens them its own way). No PIN sessions: the sale is stored all the same."""
    sent = max(o.updated_at for o in orders) + dt.timedelta(minutes=1)
    answer = rig.push(device, orders=orders, shifts=shifts, sent=sent)
    assert all(r.outcome is not PushOutcome.rejected for r in answer.results), answer


def _report(pins: Pins, token: str, **query: str) -> SalesReport:
    answer = pins.api.get(PATH, params=query, headers=auth(token))
    assert answer.status_code == 200, answer.text
    return SalesReport.model_validate(answer.json())


def test_a_manager_sees_the_day_by_hour_and_by_waiter_and_it_is_the_corte(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    day = _day(rig)
    monkeypatch.setattr(route, "_now", lambda: T0 + dt.timedelta(hours=9))  # 11 p.m.
    ana, beto, cashier = (rig.person(r) for r in ("waiter", "waiter", "cashier"))
    till = rig.device()
    shift = a_shift(till, rig.here, cashier, closed=True)
    a = _sold(rig, till, ana, cashier, shift.id, 11600, minute=0, tip=1000)  # paid 14:20
    b = _sold(rig, till, beto, cashier, shift.id, 5800, minute=50)  # paid 15:10
    _push(rig, till, [a, b], [shift])
    with pin_rig(rig, db_url) as pins:
        _the_day_is_the_corte(pins, day, shift.id, a, b, ana, beto)


def _the_day_is_the_corte(
    pins: Pins, day: dt.date, shift: UUID, a: p.Order, b: p.Order, ana: UUID, beto: UUID
) -> None:
    token = pins.staff_token(pins.session())  # the manager's PIN session
    by_hour = _report(pins, token, group_by="hour")
    assert (by_hour.location_id, by_hour.start, by_hour.end) == (pins.rig.here, day, day)
    assert [(r.key, r.label, r.net_sales, r.tickets) for r in by_hour.rows] == [
        (f"{day}T14:00", "14:00", a.totals.total, 1),
        (f"{day}T15:00", "15:00", b.totals.total, 1),
    ]
    by_staff = _report(pins, token, group_by="staff")
    assert [(r.key, r.net_sales, r.tickets, r.tips) for r in by_staff.rows] == [
        (str(ana), a.totals.total, 1, 1000),
        (str(beto), b.totals.total, 1, 0),
    ]
    assert all(r.label for r in by_staff.rows)

    corte = pins.api.get(f"/v1/shifts/{shift}", headers=auth(token))
    assert corte.status_code == 200, corte.text
    report = p.ShiftReport.model_validate(corte.json())
    total = by_staff.total
    assert (total.net_sales, total.tickets, total.tips, total.discounts) == (
        report.net_sales,
        report.orders_closed,
        report.tips,
        report.discounts,
    )
    assert (total.voids_count, total.voids_amount) == (report.voids_count, report.voids_amount)
    assert by_hour.total == total


def test_today_is_the_server_s_business_day_not_the_tablet_s_date(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """At 2 a.m. it is still the evening's day. A bill opened at 4:30 a.m. that the tablet dated
    the next day is the evening's (the server re-dates it by the 05:00 cutoff); one opened at
    5:30 a.m. that the tablet dated the evening is the next day's."""
    day = _day(rig)
    monkeypatch.setattr(route, "_now", lambda: T0 + dt.timedelta(hours=12))  # 2 a.m.
    ana, cashier = rig.person("waiter"), rig.person("cashier")
    till = rig.device()
    shift = a_shift(till, rig.here, cashier, closed=False)
    next_day = day + dt.timedelta(days=1)
    late = _sold(rig, till, ana, cashier, shift.id, 9000, minute=14.5 * 60, dated=next_day)
    morning = _sold(rig, till, ana, cashier, shift.id, 4000, minute=15.5 * 60, dated=day)
    _push(rig, till, [late, morning], [shift])
    with pin_rig(rig, db_url) as pins:
        token = pins.staff_token(pins.session())
        today = _report(pins, token, group_by="hour")
        assert (today.start, today.end) == (day, day)
        assert [(r.key, r.net_sales) for r in today.rows] == [(f"{next_day}T04:00", 9000)]
        asked = _report(pins, token, group_by="hour", start=str(next_day), end=str(next_day))
        assert [(r.key, r.net_sales) for r in asked.rows] == [(f"{next_day}T05:00", 4000)]


@pytest.mark.parametrize("group", ["staff", "payment_method"])
def test_a_cashier_or_a_waiter_is_refused_and_reads_no_figure(pins: Pins, group: str) -> None:
    for role in ("cashier", "waiter", "kitchen"):
        person = pins.rig.person(role)
        seal_pins(pins.rig)
        token = pins.staff_token(pins.session(who=person))
        answer = pins.api.get(PATH, params={"group_by": group}, headers=auth(token))
        assert error(answer) == (403, "forbidden"), role
        assert "net_sales" not in answer.text
    with account(pins, "cashier") as bearer:
        answer = pins.api.get(PATH, params={"group_by": "hour"}, headers=bearer)
        assert error(answer) == (403, "forbidden")


@pytest.mark.parametrize("group", ["hour", "payment_method"])
def test_an_account_names_its_location_and_sees_only_its_own(pins: Pins, group: str) -> None:
    with account(pins, "owner") as bearer:
        many = pins.api.get(PATH, params={"group_by": group}, headers=bearer)
        assert error(many) == (422, "validation_error")
        here = {"group_by": group, "location_id": str(pins.rig.here)}
        assert pins.api.get(PATH, params=here, headers=bearer).status_code == 200
    token = pins.staff_token(pins.session())
    there = {"group_by": group, "location_id": str(pins.rig.there)}
    assert error(pins.api.get(PATH, params=there, headers=auth(token))) == (404, "not_found")


def test_one_date_alone_a_long_range_or_another_grouping_is_refused(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    for query in (
        {"group_by": "hour", "start": "2026-12-01"},
        {"group_by": "hour", "start": "2026-12-01", "end": "2026-12-08"},
        {"group_by": "hour", "start": "2026-12-02", "end": "2026-12-01"},
        {"group_by": "payment_method", "start": "2026-12-01", "end": "2026-12-08"},
        {"group_by": "category"},  # #1859: `item` is answered now
    ):
        answer = pins.api.get(PATH, params=query, headers=auth(token))
        assert error(answer) == (422, "validation_error"), query


def test_cash_tip_change_reversal_and_open_bill_by_method(rig: Rig, db_url: str) -> None:
    day = str(_day(rig))
    ana, cashier = rig.person("waiter"), rig.person("cashier")
    till = rig.device()
    shift = a_shift(till, rig.here, cashier, closed=False)
    a = _sold(rig, till, ana, cashier, shift.id, 18000, minute=0, tip=2000)
    cash = a.payments[0].model_copy(
        update={"method": p.PaymentMethod.cash, "tendered": 50000, "change": 30000}
    )
    b = _sold(rig, till, ana, cashier, shift.id, 5500, minute=30, tip=500)
    reversal = p.PaymentReversal(at=at(52), by=rig.person("manager"), reason_code="wrong_method")
    gone = b.payments[0].model_copy(update={"reversal": reversal})
    c = _sold(rig, till, ana, cashier, shift.id, 8200, minute=60, tip=300)
    partial = c.payments[0].model_copy(update={"amount": 4000})
    orders = [
        edited(a, payments=[cash]),
        edited(b, payments=[gone], updated_at=at(52)),
        edited(c, status=p.OrderStatus.open, closed_at=None, payments=[partial]),
    ]
    _push(rig, till, orders, [shift])
    with pin_rig(rig, db_url) as pins:
        token = pins.staff_token(pins.session())
        report = _report(pins, token, group_by="payment_method", start=day, end=day)
        assert [(r.key, r.net_sales, r.tips, r.tickets) for r in report.rows] == [
            ("cash", 18000, 2000, 1),
            ("card", 0, 300, 0),
            ("unpaid", 5500, 0, 1),
        ]
        assert (report.total.net_sales, report.total.tips, report.total.tickets) == (23500, 2300, 2)


@pytest.mark.usefixtures("knows_qr")
def test_qr_in_review_leaves_the_closed_sale_unpaid(rig: Rig, db_url: str) -> None:
    day = str(_day(rig))
    ana, cashier = rig.person("waiter"), rig.person("cashier")
    till = rig.device()
    shift = a_shift(till, rig.here, cashier, closed=False)
    bill = _sold(rig, till, ana, cashier, shift.id, 12000, minute=0, tip=500)
    qr = bill.payments[0].model_copy(
        update={"method": p.PaymentMethod.qr, "reference": "pi_forged"}
    )
    _push(rig, till, [edited(bill, payments=[qr])], [shift])
    with pin_rig(rig, db_url) as pins:
        token = pins.staff_token(pins.session())
        report = _report(pins, token, group_by="payment_method", start=day, end=day)
        assert [(r.key, r.net_sales, r.tips) for r in report.rows] == [("unpaid", 12000, 0)]
