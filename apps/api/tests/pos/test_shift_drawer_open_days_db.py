"""#410 (contract v0.19, ERMO's "Count open days"): against the database, the register's next
drawer is counted in the location's open days, in centavos (minutes after T0, as the rig counts).

On top of `shift_rig`'s day (Centro's S1 on the Centro tablet, Thursday, counted 1,150.00 against
an expected 1,146.00: +400), Centro is closed Friday and Saturday. The register opens S1d on
Sunday, three calendar days later but the next open day. A waiter tablet still holding S1 takes
L there: 30.00 cash naming S1. S1d is its drawer: S1 keeps what its cashier counted, S1d expects
its float plus 30.00, and a tablet that starts in S1d works out the same from its snapshot. With
no closed days the same payment stays S1's (`test_shift_drawer_db.py`, #385).
"""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, Pairing
from push_rig import Rig, at
from route_rig import auth, give_token
from sales_rig import edited
from shift_rig import FLOAT, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot
from tamal_pos_core.shift_report import shift_report

pytestmark = pytest.mark.db

LATER = 3 * 1440  # three days, in the rig's minutes


def _closed_days(db_url: str, days: list[int]) -> None:
    """Set Centro's normal closed weekdays as the database owner with triggers off: no location
    change reaches a device's pull."""
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            "update public.location set closed_weekdays = %s where id = %s", (days, CENTRO)
        )


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        try:
            yield both
        finally:
            _closed_days(db_url, [])


def _report(day: Day, device: Any, shift: Any) -> p.ShiftReport:
    answer = day.device_get(device, f"/v1/pos/shifts/{shift}/report")
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


def test_the_next_open_days_drawer_has_the_late_cash(
    world: tuple[Rig, Pairing], db_url: str
) -> None:
    day = push_day(*world)
    rig, centro, who = day.rig, day.centro, day.cashier
    between = [(day.shift.business_date + dt.timedelta(n)).isoweekday() for n in (1, 2)]
    _closed_days(db_url, sorted(between))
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
        waiter_tablet, who, [rig.line(waiter_tablet, check, who, price=3000, t=LATER + 208)],
        check=check, t=LATER + 208, business_date=s1d.business_date, opened_at=at(LATER + 208),
    )  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=day.shift.id, method=p.PaymentMethod.cash,
        amount=3000, created_at=at(LATER + 210), created_by=who, device_id=waiter_tablet,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=at(LATER + 211), by=who,
        device_id=waiter_tablet,
    )  # fmt: skip
    late = edited(
        late, payments=[pay], events=[*late.events, closing], status=p.OrderStatus.closed,
        closed_at=at(LATER + 211), updated_at=at(LATER + 211),
    )  # fmt: skip
    answer = rig.push(waiter_tablet, orders=[late], sent=sent)
    assert all(x.code is None for x in answer.results), answer
    s1 = _report(day, centro, day.shift.id)
    later = _report(day, centro, s1d.id)
    # S1's cashier is not 30.00 short; the row names S1d's drawer
    assert (s1.expected_cash, s1.difference) == (114600, 400)
    assert [c.drawer_shift_id for c in s1.after_close if c.payment_id == pay.id] == [s1d.id]
    assert later.expected_cash == FLOAT + 3000
    assert [c.payment_id for c in later.paid_into_closed] == [pay.id]
    total = s1.expected_cash + later.expected_cash
    assert total == FLOAT + FLOAT + (11600 + 1000) + 3000 + day.cash_in.amount
    # a tablet that starts in S1d holds L and S1, and its own sum is the server's
    got = day.qr.api.get(
        "/v1/pos/snapshot",
        params={"location_id": str(rig.here)},
        headers=auth(day.tokens[waiter_tablet]),
    )
    assert got.status_code == 200, got.text
    snap = PosSnapshot.model_validate(got.json())
    assert snap.location.closed_weekdays == sorted(between)
    assert late.id in {o.id for o in snap.shift_orders}
    assert day.shift.id in {s.id for s in snap.payment_shifts}
    tablet = shift_report(
        s1d, snap.open_orders + snap.shift_orders, snap.cash_movements,
        location_name=later.location_name, names={},
        shifts=snap.open_shifts + snap.payment_shifts,
        closed_weekdays=snap.location.closed_weekdays,
    )  # fmt: skip
    for field in ("by_method", "expected_cash", "paid_not_in_sales", "paid_into_closed"):
        assert getattr(tablet, field) == getattr(later, field), field
