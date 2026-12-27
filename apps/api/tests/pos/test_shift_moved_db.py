"""#383 cases 2 and 3 (contract v0.17): a sale that moves after a shift's count is listed in the
counted shift's report, against the database (minutes after T0, as the rig counts).

ERMO's decision (2026-12-10, "Show a moved line"). At Centro, Ana's tablet opens her shift A at 0
and she counts it at 600 (1,000.00). Beto's tablet opens his shift B at 500, which reaches the
server only after Ana's count:

- M: 50.00, closed at 550 on Ana's tablet with a 50.00 card payment into B, pushed before the
  count: the server does not have B yet, so the payment is a stray and the sale is Ana's (rule 2:
  the shift open on the tablet that closed it). B arrives: the payment decides, and the sale is
  Beto's. Ana's report says so: "Venta de $50 movida al turno de Beto" (case 3);
- N: 30.00 with no payment, cancelled at 560 on Ana's tablet before the count (Ana's). After the
  count Beto's tablet, whose clock is behind, pushes its own cancel stamped 520: the first end is
  now on Beto's tablet while B was open, so the cancel is Beto's (case 2).

Ana's counted cash never changes (the card payment was never in her drawer).
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, OWNER, Pairing
from push_rig import Rig, at
from route_rig import auth, give_token
from sales_rig import edited
from shift_rig import FLOAT, restaurant

from tamal_contracts import pos as p

pytestmark = pytest.mark.db

SENT = at(900)
"""When the rig pushes: after everything it pushes happened, so nothing is `clock_skew`."""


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


def _ended(rig: Rig, device: UUID, by: UUID, price: int, t: float, kind: str,
           *pays: p.Payment, check: UUID) -> p.Order:  # fmt: skip
    one = rig.line(device, check, by, price=price, t=t - 5)
    doc = rig.order(device, by, [one], check=check, t=t - 5)
    end = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind(kind), at=at(t), by=by, device_id=device)
    when = {"closed_at": at(t)} if kind == "closed" else {"cancelled_at": at(t)}
    return edited(
        doc, status=p.OrderStatus(kind), events=[end], payments=list(pays), updated_at=at(t),
        **when,
    )  # fmt: skip


def test_a_sale_moved_after_the_count_is_listed_where_it_was_counted(
    world: tuple[Rig, Pairing],
) -> None:
    rig, qr = world
    ana_tablet, beto_tablet = rig.device(CENTRO), rig.device(CENTRO)
    token = give_token(rig, ana_tablet)
    ana, beto, boss = rig.person("cashier"), rig.person("cashier"), rig.person("manager")
    a = _shift(ana_tablet, ana, 0)
    b = _shift(beto_tablet, beto, 500)

    def push(device: UUID, **docs: Any) -> None:
        answer = rig.push(device, sent=SENT, **docs)
        assert all(x.code is None for x in answer.results), answer

    def report(shift: UUID) -> p.ShiftReport:
        # #1666 (the blind count): a shift still open is the owner's to read, not the tablet's
        answer = qr.api.get(f"/v1/pos/shifts/{shift}/report", headers=auth(token))
        if answer.status_code == 403 and answer.json()["error"]["code"] == "forbidden":
            answer = qr.api.get(f"/v1/shifts/{shift}", headers=qr.bearer(OWNER))
            assert answer.status_code == 200, answer.text
            assert answer.json()["shift"]["close"] is None, "a counted shift answered 403"
        assert answer.status_code == 200, answer.text
        return p.ShiftReport.model_validate(answer.json())

    push(ana_tablet, shifts=[a])
    m_check, n_check = uuid4(), uuid4()
    card = p.Payment(
        id=uuid4(), check_id=m_check, shift_id=b.id, method=p.PaymentMethod.card, amount=5000,
        created_at=at(550), created_by=ana, device_id=ana_tablet,
    )  # fmt: skip
    m = _ended(rig, ana_tablet, ana, 5000, 550, "closed", card, check=m_check)
    n = _ended(rig, ana_tablet, boss, 3000, 560, "cancelled", check=n_check)
    push(ana_tablet, orders=[m, n])
    count = p.ShiftClose(at=at(600), by=ana, counted_cash=FLOAT, expected_cash=FLOAT,
                         difference=0)  # fmt: skip
    push(ana_tablet, shifts=[a.model_copy(update={"status": p.ShiftStatus.closed, "close": count})])
    at_count = report(a.id)
    assert (at_count.orders_closed, at_count.orders_cancelled, at_count.net_sales) == (1, 1, 5000)
    assert [s.payment_id for s in at_count.stray_payments] == [card.id]
    assert at_count.moved_sales == []

    push(beto_tablet, shifts=[b])  # Beto's shift reaches the server after Ana's count
    behind = p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.cancelled, at=at(520), by=boss,
                          device_id=beto_tablet)  # fmt: skip
    push(beto_tablet, orders=[edited(n, events=[*n.events, behind], updated_at=at(560))])
    now = report(a.id)
    # by when each order first ended: N at 520 (Beto's cancel), M at 550
    assert now.moved_sales == [
        p.MovedSale(
            order_id=n.id, folio=n.folio, amount=0, from_shift_id=a.id, to_shift_id=b.id,
            other_cashier_id=beto,
        ),
        p.MovedSale(
            order_id=m.id, folio=m.folio, amount=5000, from_shift_id=a.id, to_shift_id=b.id,
            other_cashier_id=beto,
        ),
    ]  # fmt: skip
    assert beto in now.staff_names
    assert (now.orders_closed, now.orders_cancelled, now.net_sales, now.stray_payments) == (
        0, 0, 0, []
    )  # fmt: skip
    # the counted cash and the drawer did not change
    assert (now.expected_cash, now.counted_cash, now.difference) == (FLOAT, FLOAT, 0)
    beto_report = report(b.id)
    assert (beto_report.orders_closed, beto_report.orders_cancelled) == (1, 1)
    assert beto_report.moved_sales == []  # still open: nothing was counted


def test_a_sale_the_server_first_gets_after_the_count(world: tuple[Rig, Pairing]) -> None:
    """Both shifts are stored before Ana's count. After it, Ana's tablet (offline until then)
    pushes L, 40.00 unpaid, closed at 590, and K, closed at 580 with a card payment into B.
    The server had no end of either at the count: L comes into Ana's shift from none (listed,
    "Venta de $40 movida a este turno"); K was never Ana's (not listed)."""
    rig, qr = world
    ana_tablet, beto_tablet = rig.device(CENTRO), rig.device(CENTRO)
    token = give_token(rig, ana_tablet)
    ana, beto = rig.person("cashier"), rig.person("cashier")
    a = _shift(ana_tablet, ana, 0)
    b = _shift(beto_tablet, beto, 500)
    for device, shift in ((ana_tablet, a), (beto_tablet, b)):
        assert all(x.code is None for x in rig.push(device, sent=SENT, shifts=[shift]).results)
    count = p.ShiftClose(at=at(600), by=ana, counted_cash=FLOAT, expected_cash=FLOAT,
                         difference=0)  # fmt: skip
    closed = a.model_copy(update={"status": p.ShiftStatus.closed, "close": count})
    assert all(x.code is None for x in rig.push(ana_tablet, sent=SENT, shifts=[closed]).results)

    k_check = uuid4()
    card = p.Payment(
        id=uuid4(), check_id=k_check, shift_id=b.id, method=p.PaymentMethod.card, amount=5000,
        created_at=at(580), created_by=ana, device_id=ana_tablet,
    )  # fmt: skip
    k = _ended(rig, ana_tablet, ana, 5000, 580, "closed", card, check=k_check)
    late = _ended(rig, ana_tablet, ana, 4000, 590, "closed", check=uuid4())
    answer = rig.push(ana_tablet, sent=SENT, orders=[k, late])
    assert all(x.code is None for x in answer.results), answer

    got = qr.api.get(f"/v1/pos/shifts/{a.id}/report", headers=auth(token))
    assert got.status_code == 200, got.text
    now = p.ShiftReport.model_validate(got.json())
    assert now.moved_sales == [
        p.MovedSale(
            order_id=late.id, folio=late.folio, amount=4000, from_shift_id=None,
            to_shift_id=a.id, other_cashier_id=None,
        )
    ]  # fmt: skip
    assert (now.orders_closed, now.net_sales, now.after_close) == (1, 4000, [])
    assert (now.expected_cash, now.counted_cash, now.difference) == (FLOAT, FLOAT, 0)
