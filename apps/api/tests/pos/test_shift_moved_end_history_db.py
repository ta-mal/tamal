"""#476 (follow-up of #466): against the database, an order whose end is only its `closed_at` is
rebuilt at a shift's count with the `closed_at` the server had then (`pos_order.end_history`),
not the one it has now (minutes after T0, as the rig counts).

At Centro, Ana's tablet opens A at 0 and Beto's tablet opens B at 500; both reach the server
before Ana counts A at 600. Before the count, Ana's tablet pushes order P, 50.00, paid 25.00 into
B at 510 and 25.00 into A at 540, closed at 550 with `closed_at` alone: its closing payment then
is A's, so it is Ana's sale. After the count Beto's tablet pushes the same order closed at 520,
with no end event; the merge keeps the earlier time, so the closing payment is now B's, and the
sale left A. Before #476 the count read 520 too, and A's report listed nothing.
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


def test_an_earlier_closed_at_pushed_after_the_count_is_listed(
    world: tuple[Rig, Pairing],
) -> None:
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

    def card(shift: p.Shift, device: UUID, by: UUID, t: float) -> p.Payment:
        return p.Payment(
            id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.card,
            amount=2500, created_at=at(t), created_by=by, device_id=device,
        )  # fmt: skip

    push(ana_tablet, shifts=[a])
    push(beto_tablet, shifts=[b])
    check = uuid4()
    doc = rig.order(ana_tablet, ana, [rig.line(ana_tablet, check, ana, price=5000, t=505)],
                    check=check, t=505)  # fmt: skip
    sale = edited(
        doc, status=p.OrderStatus.closed, closed_at=at(550), updated_at=at(550),
        payments=[card(b, beto_tablet, beto, 510), card(a, ana_tablet, ana, 540)],
    )  # fmt: skip
    push(ana_tablet, orders=[sale])
    count = p.ShiftClose(at=at(600), by=ana, counted_cash=FLOAT, expected_cash=FLOAT,
                         difference=0)  # fmt: skip
    push(ana_tablet, shifts=[a.model_copy(update={"status": p.ShiftStatus.closed, "close": count})])
    at_count = report(a.id)
    assert (at_count.orders_closed, at_count.net_sales, at_count.moved_sales) == (1, 5000, [])

    push(beto_tablet, orders=[edited(sale, closed_at=at(520), updated_at=at(551))])
    now = report(a.id)
    assert now.moved_sales == [
        p.MovedSale(
            order_id=sale.id, folio=sale.folio, amount=5000, from_shift_id=a.id,
            to_shift_id=b.id, other_cashier_id=beto,
        )
    ]  # fmt: skip
    assert (now.orders_closed, now.net_sales) == (0, 0)
    assert (now.expected_cash, now.counted_cash, now.difference) == (FLOAT, FLOAT, 0)


def test_the_shift_a_sale_had_at_the_count_is_read_from_the_history(
    world: tuple[Rig, Pairing],
) -> None:
    """Carlos's tablet opens C at 610, after Ana's shift A closed at 600, and closes order Q
    unpaid at 650 with `closed_at` alone, both stored before Ana counts: Q is Carlos's sale
    (rule 2). After the count Ana's tablet pushes Q closed at 550, inside A: Q is Ana's now, and
    came from Carlos. C is read only because the history says Q once ended at 650 (it shares no
    time with A and no payment names it)."""
    rig, qr = world
    ana_tablet, carlos_tablet = rig.device(CENTRO), rig.device(CENTRO)
    token = give_token(rig, ana_tablet)
    ana, carlos = rig.person("cashier"), rig.person("cashier")
    a, c = _shift(ana_tablet, ana, 0), _shift(carlos_tablet, carlos, 610)

    def push(device: UUID, **docs: Any) -> None:
        answer = rig.push(device, sent=SENT, **docs)
        assert all(x.code is None for x in answer.results), answer

    def report(shift: UUID) -> p.ShiftReport:
        answer = qr.api.get(f"/v1/pos/shifts/{shift}/report", headers=auth(token))
        assert answer.status_code == 200, answer.text
        return p.ShiftReport.model_validate(answer.json())

    push(ana_tablet, shifts=[a])
    push(carlos_tablet, shifts=[c])
    check = uuid4()
    doc = rig.order(carlos_tablet, carlos,
                    [rig.line(carlos_tablet, check, carlos, price=3000, t=620)],
                    check=check, t=620)  # fmt: skip
    q = edited(doc, status=p.OrderStatus.closed, closed_at=at(650), updated_at=at(650))
    push(carlos_tablet, orders=[q])
    count = p.ShiftClose(at=at(600), by=ana, counted_cash=FLOAT, expected_cash=FLOAT,
                         difference=0)  # fmt: skip
    push(ana_tablet, shifts=[a.model_copy(update={"status": p.ShiftStatus.closed, "close": count})])
    at_count = report(a.id)
    assert (at_count.orders_closed, at_count.moved_sales) == (0, [])

    push(ana_tablet, orders=[edited(q, closed_at=at(550), updated_at=at(651))])
    now = report(a.id)
    assert now.moved_sales == [
        p.MovedSale(
            order_id=q.id, folio=q.folio, amount=3000, from_shift_id=c.id,
            to_shift_id=a.id, other_cashier_id=carlos,
        )
    ]  # fmt: skip
    assert (now.orders_closed, now.net_sales) == (1, 3000)
