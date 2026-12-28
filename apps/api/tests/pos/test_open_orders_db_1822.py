"""#1822 (proposed, recommended default "mesas-abiertas"): the server's corte names the tables open
at its cut and the cobros taken on them, as the tablet does from its own documents.

On top of `shift_rig`'s day (Centro's shift S1, closed at second 200):

- Mesa 5, opened at 0 and still open, $570.00: three seats paid into S1 at 100 to 102 ($45.00
  card, $85.00 cash, $75.00 card + $11.25 tip): $205.00 on a table open at the close;
- Mesa 2, opened three days before and still open, $130.00, nothing paid (an old open table
  with no payment: only the open-orders branch of the read loads it);
- Mesa 3, of two days before, opened then and cancelled at 260, after S1's close, with nothing
  paid: open at the cut (only the ended-after-the-close branch loads it);
- Mesa 4, opened at 300, after the close, still open: not open at the cut;
- Mesa 6, of two days before (opened 10 s after Mesa 3), cancelled at 50, reopened at 120 and
  cancelled again at 400 (its `cancelled_at` still the first, 50, before the close): open at the
  cut, which only its events tell (the ended-after-the-close branch loads it as reopened).

The answer is `tamal_pos_core.shift_report` on the same documents.
"""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import Pairing
from push_rig import T0, Rig, at
from sales_rig import edited
from shift_rig import SENT, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report

pytestmark = pytest.mark.db

DAY = dt.timedelta(days=1)


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


def _mesa(day: Day, label: str, price: int, *, opened: dt.datetime, t: float) -> p.Order:
    rig, check = day.rig, uuid4()
    one = rig.line(day.centro, check, day.cashier, price=price, t=t)
    return rig.order(
        day.centro, day.cashier, [one], check=check, t=t, table_label=label, opened_at=opened,
        business_date=opened.astimezone(T0.tzinfo).date(),
    )  # fmt: skip


def _pay(day: Day, order: p.Order, amount: int, t: float, method: str, tip: int = 0) -> p.Payment:
    return p.Payment(
        id=uuid4(), check_id=order.checks[0].id, shift_id=day.shift.id,
        method=p.PaymentMethod(method), amount=amount, tip=tip, created_at=at(t),
        created_by=day.cashier, device_id=day.centro,
    )  # fmt: skip


@pytest.fixture
def tables(world: tuple[Rig, Pairing]) -> tuple[Day, list[p.Order]]:
    day = push_day(*world)
    mesa5 = _mesa(day, "5", 57000, opened=at(0), t=0)
    seats = [
        _pay(day, mesa5, 4500, 100, "card"),
        _pay(day, mesa5, 8500, 101, "cash"),
        _pay(day, mesa5, 7500, 102, "card", tip=1125),
    ]
    mesa5 = edited(mesa5, payments=seats, updated_at=at(102))
    mesa2 = _mesa(day, "2", 13000, opened=at(0) - 3 * DAY, t=0)
    mesa3 = _mesa(day, "3", 9000, opened=at(0) - 2 * DAY, t=0)
    gone = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.cancelled, at=at(260), by=day.cashier,
        device_id=day.centro, data={"cycle": 0},
    )  # fmt: skip
    mesa3 = edited(mesa3, status=p.OrderStatus.cancelled, cancelled_at=at(260), events=[gone],
                   updated_at=at(260))  # fmt: skip
    mesa4 = _mesa(day, "4", 4500, opened=at(300), t=300)
    mesa6 = _mesa(day, "6", 7000, opened=at(10) - 2 * DAY, t=0)
    cycles = [
        p.OrderEvent(
            id=uuid4(), kind=kind, at=at(t), by=day.cashier, device_id=day.centro,
            data={"cycle": cycle},
        )
        for kind, t, cycle in [
            (p.OrderEventKind.cancelled, 50, 0),
            (p.OrderEventKind.reopened, 120, 1),
            (p.OrderEventKind.cancelled, 400, 1),
        ]
    ]  # fmt: skip
    mesa6 = edited(mesa6, status=p.OrderStatus.cancelled, cancelled_at=at(50), reopen_count=1,
                   events=cycles, updated_at=at(400))  # fmt: skip
    orders = [mesa5, mesa2, mesa3, mesa4, mesa6]
    answer = day.rig.push(day.centro, orders=orders, sent=SENT + dt.timedelta(seconds=10))
    assert all(r.code is None for r in answer.results), answer
    return day, orders


def _server(day: Day, shift: UUID) -> p.ShiftReport:
    answer = day.report_get(day.centro, shift)
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


def _ours(report: p.ShiftReport, orders: list[p.Order]) -> list[p.OpenOrder]:
    """The report's rows of the test's own orders (the seed has open bills at Centro too)."""
    ids = {o.id for o in orders}
    return [r for r in report.open_orders if r.order_id in ids]


def test_the_server_names_the_tables_open_at_the_close(tables: tuple[Day, list[p.Order]]) -> None:
    day, orders = tables
    report = _server(day, day.shift.id)
    # Mesa 2 (three days ago), Mesa 3 (two days ago, cancelled after the close), Mesa 6 (two days
    # ago, reopened before the close), Mesa 5; not 4. Mesa 6 owes $0.00: a cancelled bill's total
    # now (#1828)
    rows = _ours(report, orders)
    assert [(r.table_label, r.paid) for r in rows] == [
        ("2", 0),
        ("3", 0),
        ("6", 0),
        ("5", 20500),
    ]
    assert [r.due for r in rows if r.table_label != "6"] == [13000, 9000, 36500]
    # the seed's open bills at Centro are listed too; every row is counted
    assert report.open_orders_count == len(report.open_orders)
    assert report.open_orders_due == sum(r.due for r in report.open_orders)
    # the rig's day sold A and B; Mesa 5's three seats are on a table open at the close
    assert (report.paid_not_in_sales, report.paid_on_open_orders) == (20500, 20500)


def test_the_server_answers_what_the_tablet_works_out(tables: tuple[Day, list[p.Order]]) -> None:
    day, orders = tables
    server = _server(day, day.shift.id)
    stored = {o.id: o for o in [day.a, day.b, *orders]}
    tablet = shift_report(
        server.shift, list(stored.values()), [day.cash_in], location_name=server.location_name,
        names={}, shifts=[server.shift],
    )  # fmt: skip
    # the server's documents of the test's orders, as stored, read the same as the tablet's
    assert _ours(server, orders) == tablet.open_orders
    for field in ("paid_on_open_orders", "paid_not_in_sales", "net_sales"):
        assert getattr(server, field) == getattr(tablet, field), field
