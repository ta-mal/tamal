"""#358 and #292, contract v0.9: the shift report against the database, in centavos.

On top of `shift_rig`'s day (Centro's closed shift S1 and Polanco's open shift), a second Centro
tablet opens shift S2 at second 150, and:

- order X, 200.00 (IVA 2759): 80.00 cash into S1 at 100, 120.00 by card into S2 at 210, closed
  at 211. Its sale counts once, in S2 (the closing payment); S1 keeps its 80.00 of cash;
- order Y, a whole courtesy of 50.00 with no payment, closed on the second tablet at 220: in S2;
- the rig's order P is Polanco's and its payment names Centro's S1, no shift of Polanco: it is
  listed in Polanco's report and in no number (#292).

What the tablet prints from its own documents (`tamal_pos_core.shift_report`) is what the server
answers.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import OWNER, Pairing
from push_rig import Rig, at
from route_rig import give_token
from sales_rig import edited
from shift_rig import FLOAT, SENT, Day, push_day, restaurant

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report

pytestmark = pytest.mark.db


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@dataclass
class Split:
    day: Day
    second: UUID
    s2: p.Shift
    x: p.Order
    y: p.Order


def _report(day: Day, device: UUID, shift: UUID) -> p.ShiftReport:
    answer = day.report_get(device, shift)
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


@pytest.fixture
def split(world: tuple[Rig, Pairing]) -> Split:
    day = push_day(*world)
    rig = day.rig
    second = rig.device(rig.here)
    day.tokens[second] = give_token(rig, second)
    s2 = day.shift.model_copy(
        update={
            "id": uuid4(), "device_id": second, "opened_at": at(150), "status": p.ShiftStatus.open,
            "close": None, "updated_at": at(150), "flags": [], "received": [], "recount": None,
        }
    )  # fmt: skip
    check = uuid4()
    x = rig.order(second, day.cashier, [rig.line(second, check, day.cashier, price=20000, t=90)],
                  check=check, t=90)  # fmt: skip
    pays = [
        p.Payment(id=uuid4(), check_id=check, shift_id=day.shift.id, method=p.PaymentMethod.cash,
                  amount=8000, created_at=at(100), created_by=day.cashier, device_id=day.centro),
        p.Payment(id=uuid4(), check_id=check, shift_id=s2.id, method=p.PaymentMethod.card,
                  amount=12000, created_at=at(210), created_by=day.cashier, device_id=second),
    ]  # fmt: skip
    x = edited(x, payments=pays, status=p.OrderStatus.closed, closed_at=at(211), updated_at=at(211))
    check = uuid4()
    courtesy = p.Discount(
        kind=p.DiscountKind.courtesy, reason_code="cortesia", at=at(215), by=day.cashier
    )
    gift = rig.line(second, check, day.cashier, price=5000, t=215).model_copy(
        update={"discount": courtesy}
    )
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=at(220), by=day.cashier, device_id=second
    )
    y = rig.order(second, day.cashier, [gift], check=check, t=215)
    y = edited(
        y, events=[closing], status=p.OrderStatus.closed, closed_at=at(220), updated_at=at(220)
    )
    answer = rig.push(second, orders=[x, y], shifts=[s2], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    return Split(day=day, second=second, s2=s2, x=x, y=y)


def test_a_split_order_counts_its_sale_once(split: Split) -> None:
    day = split.day
    assert (split.x.totals.total, split.x.totals.tax, split.y.totals.total) == (20000, 2759, 0)
    s1 = _report(day, day.centro, day.shift.id)
    s2 = _report(day, split.second, split.s2.id)
    # S1: the rig's A and B (17400) and none of X's sale; X's 80.00 cash is in its drawer
    assert (s1.orders_closed, s1.net_sales, s1.tax) == (2, 17400, 1600 + 800)
    assert s1.expected_cash == 114600 + 8000
    assert (s1.paid_not_in_sales, s1.sales_paid_elsewhere) == (8000, 0)
    # S2: X's whole sale and Y's courtesy; only its own 120.00 by card
    assert (s2.orders_closed, s2.net_sales, s2.tax, s2.courtesies) == (2, 20000, 2759, 5000)
    assert s2.by_method == [
        p.MethodTotal(method=p.PaymentMethod.card, count=1, amount=12000, tips=0)
    ]
    assert s2.expected_cash == FLOAT
    assert (s2.paid_not_in_sales, s2.sales_paid_elsewhere) == (0, 8000)
    # the day's shifts add to the day's sales once
    assert s1.net_sales + s2.net_sales == 11600 + 5800 + 20000


def test_the_server_answers_what_the_second_tablet_prints(split: Split) -> None:
    day = split.day
    served = _report(day, split.second, split.s2.id)
    printed = shift_report(
        split.s2,
        day.held_open(split.second, day.a, day.b, split.x, split.y),  # #1822: and its open bills
        [day.cash_in],
        location_name=served.location_name,
        names={day.cashier: "Prueba"},
        shifts=[day.shift, split.s2],
    )
    assert served.model_dump(exclude={"shift"}) == printed.model_dump(exclude={"shift"})
    office = day.user_get(OWNER, f"/v1/shifts/{split.s2.id}")
    assert office.status_code == 200 and office.json() == served.model_dump(mode="json")


def test_a_payment_naming_no_shift_of_the_location_is_listed_where_it_belongs(split: Split) -> None:
    """#292: Polanco's order P paid 90.00 cash into Centro's S1."""
    day = split.day
    polanco = _report(day, day.polanco, day.polanco_shift.id)
    pay = day.stray.payments[0]
    assert polanco.stray_payments == [
        p.StrayPayment(
            order_id=day.stray.id, folio=day.stray.folio, payment_id=pay.id,
            method=p.PaymentMethod.cash, amount=9000, tip=0, shift_id=day.shift.id,
        )
    ]  # fmt: skip
    # since v0.10 (#379) P's sale is Polanco's, in the shift open on the tablet that closed it;
    # its money went into no Polanco drawer
    assert (polanco.net_sales, polanco.expected_cash, polanco.by_method) == (9000, FLOAT, [])
    assert polanco.sales_paid_elsewhere == 9000
    # S1 is a shift of Centro, and Centro's own orders name only its shifts
    assert _report(day, day.centro, day.shift.id).stray_payments == []
    assert _report(day, split.second, split.s2.id).stray_payments == []
