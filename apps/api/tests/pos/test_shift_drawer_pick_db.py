"""#408 (cases 2 and 3), contract v0.14, against the database, in centavos (minutes after T0, as
the rig counts). Both start from `shift_rig`'s day: Centro's S1 on the Centro tablet, closed at 200
(float 1,000.00, counted 1,150.00).

Case 2, a tablet's own sum: the Centro tablet also holds B1, opened at 205 and still open, and B2,
opened at 207 and closed at 260. A waiter tablet takes 30.00 cash naming S1 at 210: the drawer is
B2's (the latest opened, `drawer_of`). A tablet that starts in B1 holds B2 only because the
snapshot's `payment_shifts` carries it, and prints B1's expected cash as the server does.

Case 3, a listing: the waiter tablet is another register. Its Y closed at 200 and its W opened at
205, after S1's close, so no window of S1's report reaches W. Order O is sold in S1 (30.00 cash at
30) and takes 10.00 cash naming Y at 210: W's drawer. S1's report lists it with
`drawer_shift_id` W, not Y.
"""

from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, Pairing
from push_rig import Rig, at
from route_rig import auth, give_token
from sales_rig import edited
from shift_rig import FLOAT, SENT, Day, a_shift, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot
from tamal_pos_core.shift_report import shift_report

pytestmark = pytest.mark.db


@pytest.fixture
def world(conn: object, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:  # type: ignore[arg-type]
        yield both


def _report(day: Day, device: UUID, shift: UUID) -> p.ShiftReport:
    answer = day.device_get(device, f"/v1/pos/shifts/{shift}/report")
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


def _later(day: Day, opened: float, closed: float | None = None) -> p.Shift:
    """A shift of S1's register, opened at `opened` (closed at `closed`, counting what it
    expects: the float and the 30.00 of case 2's payment for the closed one)."""
    close = None
    if closed is not None:
        close = p.ShiftClose(
            at=at(closed), by=day.cashier, counted_cash=FLOAT + 3000,
            expected_cash=FLOAT + 3000, difference=0,
        )  # fmt: skip
    return day.shift.model_copy(
        update={
            "id": uuid4(), "opened_at": at(opened), "updated_at": at(closed or opened),
            "status": p.ShiftStatus.closed if close else p.ShiftStatus.open, "close": close,
            "flags": [], "received": [], "recount": None,
        }
    )  # fmt: skip


def _paid_late(rig: Rig, day: Day, tablet: UUID, shift_id: UUID) -> p.Order:
    check = uuid4()
    who = day.cashier
    order = rig.order(
        tablet, who, [rig.line(tablet, check, who, price=3000, t=208)], check=check, t=208
    )
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift_id, method=p.PaymentMethod.cash,
        amount=3000, created_at=at(210), created_by=who, device_id=tablet,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=at(211), by=who, device_id=tablet
    )
    return edited(
        order, payments=[pay], events=[*order.events, closing], status=p.OrderStatus.closed,
        closed_at=at(211), updated_at=at(211),
    )  # fmt: skip


def test_a_tablet_in_the_earlier_open_shift_prints_the_servers_sum(
    world: tuple[Rig, Pairing],
) -> None:
    day = push_day(*world)
    rig, centro = day.rig, day.centro
    b1, b2 = _later(day, 205), _later(day, 207, 260)
    answer = rig.push(centro, shifts=[b1, b2], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    waiter = rig.device(rig.here)
    day.tokens[waiter] = give_token(rig, waiter)
    late = _paid_late(rig, day, waiter, day.shift.id)
    answer = rig.push(waiter, orders=[late], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    served = _report(day, centro, b1.id)
    assert served.expected_cash == FLOAT  # the 30.00 is B2's: its drawer, the latest opened
    assert _report(day, centro, b2.id).expected_cash == FLOAT + 3000
    got = day.qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(rig.here)},
        headers=auth(day.tokens[waiter]),
    )
    assert got.status_code == 200, got.text
    snap = PosSnapshot.model_validate(got.json())
    assert [s.id for s in snap.open_shifts if s.device_id == centro] == [b1.id]
    assert b2.id in {s.id for s in snap.payment_shifts}
    tablet = shift_report(
        b1, snap.open_orders + snap.shift_orders, snap.cash_movements,
        location_name=served.location_name, names={},
        shifts=snap.open_shifts + snap.payment_shifts,
    )  # fmt: skip
    assert tablet.expected_cash == served.expected_cash


def test_a_late_payment_into_another_registers_shift_names_its_next_drawer(
    world: tuple[Rig, Pairing],
) -> None:
    day = push_day(*world)
    rig, who = day.rig, day.cashier
    waiter = rig.device(rig.here)
    day.tokens[waiter] = give_token(rig, waiter)
    y = a_shift(waiter, CENTRO, who, closed=True)
    w = a_shift(waiter, CENTRO, who, closed=False).model_copy(
        update={"opened_at": at(205), "updated_at": at(205)}
    )
    answer = rig.push(waiter, shifts=[y, w], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    check = uuid4()
    order = rig.order(
        waiter, who, [rig.line(waiter, check, who, price=4000, t=28)], check=check, t=28
    )
    pays = [
        p.Payment(
            id=uuid4(), check_id=check, shift_id=shift_id, method=p.PaymentMethod.cash,
            amount=amount, created_at=at(t), created_by=who, device_id=waiter,
        )
        for shift_id, amount, t in ((day.shift.id, 3000, 30), (y.id, 1000, 210))
    ]  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=at(31), by=who, device_id=waiter
    )
    sold_in_s1 = edited(
        order, payments=pays, events=[*order.events, closing], status=p.OrderStatus.closed,
        closed_at=at(31), updated_at=at(211),
    )  # fmt: skip
    answer = rig.push(waiter, orders=[sold_in_s1], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    s1 = _report(day, day.centro, day.shift.id)
    rows = [c for c in s1.after_close if c.payment_id == pays[1].id]
    assert [(c.kind, c.shift_id, c.drawer_shift_id) for c in rows] == [
        (p.AfterCloseKind.paid, y.id, w.id)
    ]
