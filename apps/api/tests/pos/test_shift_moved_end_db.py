"""#466 (follow-up of #383): against the database, a sale whose end the server first had only as
the order's `closed_at` (no `closed` event) is listed in `moved_sales` truly (minutes after T0, as
the rig counts). The server keeps when it first stored that end (`pos_order.end_received_at`).

At Centro, Ana's tablet opens A at 0 and Beto's tablet opens B at 500; both reach the server
before Ana counts A at 600. Before the count, Ana's tablet pushes, each with `closed_at` alone:

- P: 50.00, closed at 550 with a 50.00 card payment into A: Ana's sale. After the count its own
  `closed` event arrives. Nothing moved, so nothing is listed (case 1: before #466 it read as
  "came in from no shift");
- Q: 30.00 with no payment, closed at 560 on Ana's tablet: Ana's sale (rule 2). After the count
  Beto's tablet pushes a cancel of it stamped 520, while B was open: the first end is now
  Beto's, so the sale left A, and A's report says so (case 2: before #466 nothing was listed).
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, Pairing
from push_rig import Rig, at
from route_rig import auth, give_token
from sales_rig import edited
from shift_rig import FLOAT, restaurant

from tamal_contracts import pos as p

pytestmark = pytest.mark.db

SENT = at(900)


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


def _shift(device: UUID, by: UUID, opened: float) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=device, business_date=at(0).date(),
        opened_at=at(opened), opened_by=by, opening_float=FLOAT, status=p.ShiftStatus.open,
        updated_at=at(opened),
    )  # fmt: skip


def test_an_end_known_only_by_closed_at_is_listed_truly(world: tuple[Rig, Pairing]) -> None:
    rig, qr = world
    ana_tablet, beto_tablet = rig.device(CENTRO), rig.device(CENTRO)
    token = give_token(rig, ana_tablet)
    ana, beto = rig.person("cashier"), rig.person("cashier")
    a, b = _shift(ana_tablet, ana, 0), _shift(beto_tablet, beto, 500)

    def push(device: UUID, **docs: Any) -> None:
        answer = rig.push(device, sent=SENT, **docs)
        assert all(x.code is None for x in answer.results), answer

    def report(shift: UUID) -> p.ShiftReport:
        answer = qr.api.get(f"/v1/pos/shifts/{shift}/report", headers=auth(token))
        assert answer.status_code == 200, answer.text
        return p.ShiftReport.model_validate(answer.json())

    def closed_at_only(price: int, t: float, *pays: p.Payment, check: UUID) -> p.Order:
        doc = rig.order(ana_tablet, ana, [rig.line(ana_tablet, check, ana, price=price, t=t - 5)],
                        check=check, t=t - 5)  # fmt: skip
        return edited(
            doc, status=p.OrderStatus.closed, closed_at=at(t), payments=list(pays),
            updated_at=at(t),
        )  # fmt: skip

    push(ana_tablet, shifts=[a])
    push(beto_tablet, shifts=[b])
    p_check, q_check = uuid4(), uuid4()
    card = p.Payment(
        id=uuid4(), check_id=p_check, shift_id=a.id, method=p.PaymentMethod.card, amount=5000,
        created_at=at(550), created_by=ana, device_id=ana_tablet,
    )  # fmt: skip
    p_order = closed_at_only(5000, 550, card, check=p_check)
    q_order = closed_at_only(3000, 560, check=q_check)
    push(ana_tablet, orders=[p_order, q_order])
    count = p.ShiftClose(at=at(600), by=ana, counted_cash=FLOAT, expected_cash=FLOAT,
                         difference=0)  # fmt: skip
    push(ana_tablet, shifts=[a.model_copy(update={"status": p.ShiftStatus.closed, "close": count})])
    at_count = report(a.id)
    assert (at_count.orders_closed, at_count.net_sales, at_count.moved_sales) == (2, 8000, [])

    closing = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.closed, at=at(550), by=ana,
                           device_id=ana_tablet)  # fmt: skip
    push(ana_tablet, orders=[edited(p_order, events=[closing], updated_at=at(551))])
    cancel = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.cancelled, at=at(520), by=beto,
                          device_id=beto_tablet)  # fmt: skip
    push(beto_tablet, orders=[edited(q_order, events=[cancel], updated_at=at(561))])
    now = report(a.id)
    assert now.moved_sales == [
        p.MovedSale(
            order_id=q_order.id, folio=q_order.folio, amount=3000, from_shift_id=a.id,
            to_shift_id=b.id, other_cashier_id=beto,
        )
    ]  # fmt: skip
    assert (now.orders_closed, now.net_sales) == (1, 5000)
    assert (now.expected_cash, now.counted_cash, now.difference) == (FLOAT, FLOAT, 0)
