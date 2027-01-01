"""#1507 (contract v0.97.0, proposed, recommended default "dia-de-negocio-mi-turno"), in the
database: a snapshot's `shift_orders` also carries every order no longer open of the location's
business today (`app.business_today`), whatever shift it was paid in, so a waiter's "Mi turno" on a
tablet that downloads one after a cashier's close keeps her day's sales and tips; and
`payment_shifts` names the closed shift they were paid into. An order of another day is not sent.
"""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, POLANCO
from push_rig import T0, Rig, at
from route_rig import TODAY, auth
from sales_rig import edited
from shift_rig import SENT, Day, push_day, restaurant, sold

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot


@pytest.fixture
def day(conn: Any, db_url: str) -> Iterator[Day]:
    with restaurant(conn, db_url) as both:
        yield push_day(*both)


def _card_sale(rig: Rig, device: UUID, waiter: UUID, shift: UUID) -> p.Order:
    check = uuid4()
    one = rig.line(device, check, waiter, price=26000, t=60)
    order = rig.order(device, waiter, [one], check=check, t=60)
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.card,
        amount=order.totals.total, tip=2600, created_at=at(80), created_by=waiter,
        device_id=device,
    )  # fmt: skip
    return edited(
        order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(81), updated_at=at(81)
    )


def _sold_then_closed(day: Day, waiter: UUID) -> tuple[p.Order, p.Order, p.Shift]:
    """A Centro shift with two of the waiter's paid sales, then closed by the cashier."""
    rig, device = day.rig, day.centro
    shift = p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=device, business_date=T0.date(),
        opened_at=at(-50), opened_by=day.cashier, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-50),
    )  # fmt: skip
    sale = _card_sale(rig, device, waiter, shift.id)
    other = _card_sale(rig, device, waiter, shift.id)
    close = p.ShiftClose(
        at=at(120), by=day.cashier, counted=[p.DenominationCount(denomination=100000, count=1)],
        counted_cash=100000, expected_cash=100000, difference=0, opening_float=100000,
    )  # fmt: skip
    closed = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(120)}
    )
    answer = rig.push(device, orders=[sale, other], shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = rig.push(device, shifts=[closed], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    return sale, other, closed


def _move_to_the_day_before(day: Day, order: p.Order, days: int = 1) -> None:
    """The order is moved `days` business days before the app's pinned today (`route_rig.TODAY`,
    the rig's day), as an older sale would be stored (triggers off, as `menu_rig` does)."""
    with psycopg.connect(day.rig.db_url) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            "update public.pos_order set business_date = %s where id = %s",
            (TODAY - dt.timedelta(days=days), order.id),
        )


def _snapshot(day: Day) -> PosSnapshot:
    seen = day.qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(CENTRO)},
        headers=auth(day.tokens[day.centro]),
    )
    assert seen.status_code == 200, seen.text
    return PosSnapshot.model_validate(seen.json())


@pytest.mark.db
def test_a_snapshot_after_the_close_carries_the_days_closed_orders(day: Day) -> None:
    waiter = day.rig.person("waiter")
    sale, yesterday, closed = _sold_then_closed(day, waiter)
    # TM-1844: the week's closed bills travel too (a regular's last order); the 8th day does not
    _move_to_the_day_before(day, yesterday, days=7)
    # today's closed sale at the restaurant's other location, paid into its own shift
    there = sold(
        day.rig, day.polanco, day.cashier, day.polanco_shift.id, 9000, p.PaymentMethod.card,
        location=POLANCO,
    )  # fmt: skip
    answer = day.rig.push(day.polanco, orders=[there], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    snap = _snapshot(day)

    # of a business day more than 6 days back: not sent once its shift closed
    assert yesterday.id not in {o.id for o in snap.shift_orders}
    # of another location: never sent to this one
    assert there.id not in {o.id for o in snap.shift_orders}
    # of today: sent with its tip, and the closed shift it was paid into
    (sent,) = [o for o in snap.shift_orders if o.id == sale.id]
    assert sent.status is p.OrderStatus.closed and sent.assigned_to == waiter
    assert [pay.tip for pay in sent.payments] == [2600]
    assert closed.id in {s.id for s in snap.payment_shifts}
    assert closed.id not in {s.id for s in snap.open_shifts}


@pytest.mark.db
def test_a_snapshot_carries_the_closed_bills_of_the_last_7_business_days(day: Day) -> None:
    """TM-1844: a regular's last order is found on the tablet for a week (today and 6 before)."""
    waiter = day.rig.person("waiter")
    _, week_old, _ = _sold_then_closed(day, waiter)
    _move_to_the_day_before(day, week_old, days=6)
    snap = _snapshot(day)
    assert week_old.id in {o.id for o in snap.shift_orders}
