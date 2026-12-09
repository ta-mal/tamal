"""Review R2-M1 of #377, contract v0.10: cash taken into a closed shift is in the register's next
drawer, against the database, in centavos (seconds after T0, as the rig counts).

On top of `shift_rig`'s day (Centro's S1 on the Centro tablet, counted 1,150.00 at 200 against
an expected 1,146.00: +400), the Centro tablet opens S1b at 205 with a 1,000.00 float. A waiter
tablet that has not pulled S1's close takes L, 30.00 cash naming S1, at 210, and closes it at
211. The cash went into the register, which is S1b's drawer now:

- S1 keeps what its cashier counted (114600, +400) and lists L's payment (`drawer_shift_id` S1b);
- S1b expects FLOAT + 3000 and lists it in `paid_into_closed`; its cashier counts exactly that
  and is not 30.00 over;
- a tablet that starts in S1b gets L in its snapshot and works out the same expected cash;
- the day: S1's and S1b's expected cash are the floats, the cash taken into Centro's shifts
  (A 11600 + 1000 tip, L 3000) and the 20.00 cash-in: 217600.
"""

import datetime as dt
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import Pairing
from push_rig import Rig, at
from route_rig import auth, give_token
from sales_rig import edited
from shift_rig import FLOAT, SENT, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot
from tamal_pos_core.shift_report import shift_report

pytestmark = pytest.mark.db


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@dataclass
class Register:
    day: Day
    waiter_tablet: UUID
    next_shift: p.Shift
    late: p.Order


def _report(day: Day, device: UUID, shift: UUID) -> p.ShiftReport:
    answer = day.device_get(device, f"/v1/pos/shifts/{shift}/report")
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


@pytest.fixture
def register(world: tuple[Rig, Pairing]) -> Register:
    day = push_day(*world)
    rig, centro, who = day.rig, day.centro, day.cashier
    next_shift = day.shift.model_copy(
        update={
            "id": uuid4(), "opened_at": at(205), "status": p.ShiftStatus.open, "close": None,
            "updated_at": at(205), "flags": [], "received": [], "recount": None,
        }
    )  # fmt: skip
    answer = rig.push(centro, shifts=[next_shift], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    waiter_tablet = rig.device(rig.here)
    day.tokens[waiter_tablet] = give_token(rig, waiter_tablet)
    check = uuid4()
    late = rig.order(
        waiter_tablet, who, [rig.line(waiter_tablet, check, who, price=3000, t=208)],
        check=check, t=208,
    )  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=day.shift.id, method=p.PaymentMethod.cash,
        amount=3000, created_at=at(210), created_by=who, device_id=waiter_tablet,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=at(211), by=who, device_id=waiter_tablet
    )
    late = edited(
        late, payments=[pay], events=[*late.events, closing], status=p.OrderStatus.closed,
        closed_at=at(211), updated_at=at(211),
    )  # fmt: skip
    answer = rig.push(waiter_tablet, orders=[late], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    return Register(day, waiter_tablet, next_shift, late)


def _row(r: Register) -> p.AfterClose:
    return p.AfterClose(
        kind=p.AfterCloseKind.paid, at=at(210), order_id=r.late.id, folio=r.late.folio,
        payment_id=r.late.payments[0].id, amount=3000, shift_id=r.day.shift.id,
        drawer_shift_id=r.next_shift.id,
    )  # fmt: skip


def test_the_registers_next_drawer_has_the_late_cash(register: Register) -> None:
    day = register.day
    s1 = _report(day, day.centro, day.shift.id)
    assert (s1.expected_cash, s1.difference) == (114600, 400)
    assert _row(register) in s1.after_close
    assert s1.paid_into_closed == []
    s1b = _report(day, day.centro, register.next_shift.id)
    assert (s1b.expected_cash, s1b.paid_not_in_sales, s1b.net_sales) == (FLOAT + 3000, 3000, 0)
    assert s1b.paid_into_closed == [_row(register)]
    # the probe: S1b's cashier counts exactly what is expected, and is not 30.00 over
    counted = register.next_shift.model_copy(
        update={
            "status": p.ShiftStatus.closed, "updated_at": at(260),
            "close": p.ShiftClose(
                at=at(260), by=day.cashier, counted_cash=FLOAT + 3000,
                expected_cash=FLOAT + 3000, difference=0,
            ),
        }
    )  # fmt: skip
    answer = day.rig.push(day.centro, shifts=[counted], sent=SENT)
    assert all(x.code is None for x in answer.results), answer
    closed = _report(day, day.centro, register.next_shift.id)
    assert (closed.expected_cash, closed.difference, closed.after_close) == (FLOAT + 3000, 0, [])
    # the day: every peso of cash taken is in exactly one drawer's expected cash
    cash = (11600 + 1000) + 3000
    total = sum(_report(day, day.centro, s).expected_cash for s in (day.shift.id, counted.id))
    assert total == FLOAT + FLOAT + cash + day.cash_in.amount == 217600


def test_a_tablet_that_starts_in_the_next_shift_holds_the_late_cash(register: Register) -> None:
    day = register.day
    answer = day.qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(day.rig.here)},
        headers=auth(day.tokens[register.waiter_tablet]),
    )
    assert answer.status_code == 200, answer.text
    snap = PosSnapshot.model_validate(answer.json())
    assert register.late.id in {o.id for o in snap.shift_orders}
    assert day.shift.id in {s.id for s in snap.payment_shifts}
    served = _report(day, register.waiter_tablet, register.next_shift.id)
    tablet = shift_report(
        register.next_shift, snap.open_orders + snap.shift_orders, snap.cash_movements,
        location_name=served.location_name, names={},
        shifts=snap.open_shifts + snap.payment_shifts,
    )  # fmt: skip
    for field in ("by_method", "tips", "expected_cash", "paid_not_in_sales", "paid_into_closed"):
        assert getattr(tablet, field) == getattr(served, field), field
    assert tablet.expected_cash == FLOAT + 3000


LATER = 3 * 1440  # three days, in the rig's minutes


def test_cash_taken_three_business_days_after_the_close_is_counted_once(
    world: tuple[Rig, Pairing],
) -> None:
    """#385 (1): the register opens S1d three business days after S1. A waiter tablet still
    holding S1 takes L there: 30.00 cash naming S1 and 10.00 card naming a shift nobody has,
    so S1d's report loads L another way (a stray of its business date). S1's report never
    loads S1d (it looks for the next drawer up to two business days on), so the 30.00 stays in
    S1's money and listed; S1d's report, which knows S1 through the payment, agrees (before
    #385 it counted the 30.00 too: the day was 30.00 over)."""
    day = push_day(*world)
    rig, centro, who = day.rig, day.centro, day.cashier
    sent = at(LATER + 300)
    s1d = day.shift.model_copy(
        update={
            "id": uuid4(), "business_date": day.shift.business_date + dt.timedelta(days=3),
            "opened_at": at(LATER + 205), "status": p.ShiftStatus.open, "close": None,
            "updated_at": at(LATER + 205), "flags": [], "received": [], "recount": None,
        }
    )  # fmt: skip
    answer = rig.push(centro, shifts=[s1d], sent=sent)
    assert all(x.code is None for x in answer.results), answer
    waiter_tablet = rig.device(rig.here)
    day.tokens[waiter_tablet] = give_token(rig, waiter_tablet)
    check = uuid4()
    late = rig.order(
        waiter_tablet, who, [rig.line(waiter_tablet, check, who, price=4000, t=LATER + 208)],
        check=check, t=LATER + 208, business_date=s1d.business_date, opened_at=at(LATER + 208),
    )  # fmt: skip
    pays = [
        p.Payment(
            id=uuid4(), check_id=check, shift_id=shift_id, method=method, amount=amount,
            created_at=at(LATER + 210), created_by=who, device_id=waiter_tablet,
        )
        for shift_id, method, amount in (
            (day.shift.id, p.PaymentMethod.cash, 3000), (uuid4(), p.PaymentMethod.card, 1000),
        )
    ]  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=at(LATER + 211), by=who,
        device_id=waiter_tablet,
    )  # fmt: skip
    late = edited(
        late, payments=pays, events=[*late.events, closing], status=p.OrderStatus.closed,
        closed_at=at(LATER + 211), updated_at=at(LATER + 211),
    )  # fmt: skip
    answer = rig.push(waiter_tablet, orders=[late], sent=sent)
    assert all(x.code is None for x in answer.results), answer
    s1 = _report(day, centro, day.shift.id)
    later = _report(day, centro, s1d.id)
    assert late.id in {s.order_id for s in later.stray_payments}  # S1d's report loaded L
    cash = [c for c in s1.after_close if c.payment_id == pays[0].id]
    assert [c.drawer_shift_id for c in cash] == [day.shift.id]
    assert (s1.expected_cash, s1.difference) == (114600 + 3000, 400 - 3000)
    assert (later.expected_cash, later.paid_into_closed) == (FLOAT, [])
    # every peso of cash taken is in exactly one drawer's expected cash
    total = s1.expected_cash + later.expected_cash
    assert total == FLOAT + FLOAT + (11600 + 1000) + 3000 + day.cash_in.amount
    # a tablet that starts in S1d does not take the 30.00 either (the snapshot's bound)
    got = day.qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(rig.here)},
        headers=auth(day.tokens[waiter_tablet]),
    )
    assert got.status_code == 200, got.text
    snap = PosSnapshot.model_validate(got.json())
    tablet = shift_report(
        s1d, snap.open_orders + snap.shift_orders, snap.cash_movements,
        location_name=later.location_name, names={},
        shifts=snap.open_shifts + snap.payment_shifts,
    )  # fmt: skip
    assert tablet.expected_cash == FLOAT
