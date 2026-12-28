"""#1859 (proposed, recommended default "mas-vendido"; waiter loop r59) against the database.

`GET /v1/reports/sales?group_by=item` gives a manager "Lo más vendido hoy": each dish of the
business day's closed bills with its units and money, worked out by `tamal_pos_core.day_sales`
as the hour and waiter lists are. The server decides who is told (`reports.read`, the rest of
"Ventas de hoy"'s permission: a waiter's or a cashier's PIN session is `403` and reads no figure)
and which day "today" is (its clock, the location's cutoff, each bill's `business_date` as the
server set it). The dishes add up to the day's total to the centavo."""

import datetime as dt
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from pin_session_rig import error, pin_rig
from push_rig import T0, Rig, at
from route_rig import auth, seal_pins
from sales_rig import edited
from shift_rig import a_shift
from test_sales_report_db_1757 import PATH, _day, _push, _report

from mermia_api.v1 import sales_report as route
from tamal_contracts import pos as p

pytestmark = pytest.mark.db


def _sold(rig: Rig, device: UUID, waiter: UUID, cashier: UUID, shift: UUID, qty: str, *,
          minute: float, dated: dt.date | None = None) -> p.Order:  # fmt: skip
    """`waiter`'s table with `qty` of the rig's dish, opened at `at(minute)`, paid by card 20
    minutes later and closed then; the tablet dates it `dated` (else `T0`'s day)."""
    check = uuid4()
    one = rig.line(device, check, waiter, qty=qty, t=minute)
    header: dict[str, Any] = {"opened_at": at(minute), "business_date": dated or T0.date()}
    order = rig.order(device, waiter, [one], check=check, t=minute, **header)
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.card,
        amount=order.totals.total, tip=0, created_at=at(minute + 20), created_by=cashier,
        device_id=device,
    )  # fmt: skip
    return edited(
        order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(minute + 20),
        updated_at=at(minute + 20),
    )  # fmt: skip


def test_a_manager_reads_the_day_s_dishes_and_they_add_up_to_the_total(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """At 2 a.m. it is still the evening's day: a bill opened at 4:30 a.m. that the tablet dated
    the next day is the evening's (the 05:00 cutoff); one opened at 5:30 a.m. is the next day's."""
    day = _day(rig)
    monkeypatch.setattr(route, "_now", lambda: T0 + dt.timedelta(hours=12))  # 2 a.m.
    ana, cashier = rig.person("waiter"), rig.person("cashier")
    till = rig.device()
    shift = a_shift(till, rig.here, cashier, closed=False)
    next_day = day + dt.timedelta(days=1)
    a = _sold(rig, till, ana, cashier, shift.id, "2", minute=0)
    late = _sold(rig, till, ana, cashier, shift.id, "3", minute=14.5 * 60, dated=next_day)
    morning = _sold(rig, till, ana, cashier, shift.id, "4", minute=15.5 * 60, dated=day)
    _push(rig, till, [a, late, morning], [shift])
    with pin_rig(rig, db_url) as pins:
        token = pins.staff_token(pins.session())  # the manager's PIN session
        items = _report(pins, token, group_by="item")
        assert (items.start, items.end, items.group_by.value) == (day, day, "item")
        assert [(r.key, r.units) for r in items.rows] == [(str(rig.item), Decimal("5"))]
        assert items.total.net_sales == a.totals.total + late.totals.total
        assert sum(r.net_sales for r in items.rows) == items.total.net_sales
        assert items.total.dish_refunds == 0
        assert _report(pins, token, group_by="hour").total.net_sales == items.total.net_sales


def test_a_waiter_a_cashier_or_a_cook_is_refused_the_dishes(rig: Rig, db_url: str) -> None:
    with pin_rig(rig, db_url) as pins:
        for role in ("waiter", "cashier", "kitchen"):
            person = pins.rig.person(role)
            seal_pins(pins.rig)
            token = pins.staff_token(pins.session(who=person))
            answer = pins.api.get(PATH, params={"group_by": "item"}, headers=auth(token))
            assert error(answer) == (403, "forbidden"), role
            assert "net_sales" not in answer.text
        manager = pins.staff_token(pins.session())
        assert _report(pins, manager, group_by="item").rows == []
