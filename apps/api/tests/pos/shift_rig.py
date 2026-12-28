"""TM-176: what the shift report and the orders and shifts read tests share: the seed's restaurant
(Centro and Polanco, its owner and its Centro manager with accounts), a paired tablet at each
location with a token, and one day of a Centro cash shift pushed the way a tablet pushes it.

The day, in centavos (worked out by hand; the tests assert these numbers):

- the shift opens with a 1,000.00 float (100000);
- order A: one line of 116.00, paid 116.00 cash with a 10.00 tip;
- order B: one line of 58.00, paid by card;
- a 20.00 cash-in;
- the cashier counts 1,150.00 at the close: expected 100000 + 11600 + 1000 + 2000 = 114600, so
  the difference is +400;
- order P, at Polanco: 90.00 cash whose payment names Centro's shift (#292). It is stored (a sale
  is never refused) and is in no number of Centro's report.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import psycopg
from pairing_rig import CENTRO, OWNER, POLANCO, TENANT, Pairing, pairing
from push_rig import T0, Rig, at, open_price
from route_rig import auth, give_token
from sales_rig import edited

from tamal_contracts import pos as p
from tamal_contracts.sync import PosSnapshot

FLOAT = 100000
COUNTED = 115000
SENT = at(300)
"""When the rig pushes: after everything it pushes happened, so nothing is `clock_skew`."""


@dataclass
class Day:
    rig: Rig
    qr: Pairing
    centro: UUID
    polanco: UUID
    tokens: dict[UUID, str]
    cashier: UUID
    shift: p.Shift
    a: p.Order
    b: p.Order
    stray: p.Order
    cash_in: p.CashMovement
    polanco_shift: p.Shift

    def device_get(self, device: UUID, path: str) -> Any:
        return self.qr.api.get(path, headers=auth(self.tokens[device]))

    def user_get(self, user: UUID, path: str, **params: Any) -> Any:
        return self.qr.api.get(path, params=params, headers=self.qr.bearer(user))

    def held_open(self, device: UUID, *mine: p.Order) -> list[p.Order]:
        """`mine`, and the bills the location holds open that are not among them (the seed has
        open bills at Centro), as the device's snapshot gives them: what a tablet holds, so its
        corte names the same open tables as the server's (#1822)."""
        answer = self.qr.api.get(
            "/v1/pos/snapshot", params={"location_id": str(self.rig.here)},
            headers=auth(self.tokens[device]),
        )  # fmt: skip
        assert answer.status_code == 200, answer.text
        ids = {o.id for o in mine}
        held = PosSnapshot.model_validate(answer.json()).open_orders
        return [*mine, *(o for o in held if o.id not in ids)]

    def report_get(self, device: UUID, shift: UUID) -> Any:
        """The server's corte of `shift`, as `device` reads it (`GET /v1/pos/shifts/{id}/report`).
        #1666 (the blind count): a device no longer gets the corte of a shift still open (`403`),
        so that one is read as the owner, who may reopen (`GET /v1/shifts/{id}`): the same
        `ShiftReport`. A counted shift's is still the device's own answer: the fallback asserts
        the shift is open, so a wrong `403` on a counted one fails here."""
        answer = self.device_get(device, f"/v1/pos/shifts/{shift}/report")
        if answer.status_code == 403 and answer.json()["error"]["code"] == "forbidden":
            answer = self.user_get(OWNER, f"/v1/shifts/{shift}")
            assert answer.status_code == 200, answer.text
            assert answer.json()["shift"]["close"] is None, "a counted shift answered 403"
        return answer


def sold(
    rig: Rig,
    device: UUID,
    by: UUID,
    shift: UUID,
    price: int,
    method: p.PaymentMethod,
    *,
    tip: int = 0,
    location: UUID | None = None,
    t: float = 10,
) -> p.Order:
    """A closed order of one line, paid in full into `shift`."""
    check = uuid4()
    one = rig.line(device, check, by, price=price, t=t)
    order = rig.order(device, by, [one], check=check, t=t, location_id=location or rig.here)
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=method, amount=order.totals.total,
        tip=tip, created_at=at(t + 20), created_by=by, device_id=device,
    )  # fmt: skip
    return edited(
        order,
        payments=[pay],
        status=p.OrderStatus.closed,
        closed_at=at(t + 21),
        updated_at=at(t + 21),
    )


def a_shift(device: UUID, location: UUID, by: UUID, *, closed: bool) -> p.Shift:
    close = (
        p.ShiftClose(at=at(200), by=by, counted_cash=COUNTED, expected_cash=114600, difference=400)
        if closed
        else None
    )
    return p.Shift(
        id=uuid4(),
        location_id=location,
        device_id=device,
        business_date=T0.date(),
        opened_at=at(-60),
        opened_by=by,
        opening_float=FLOAT,
        status=p.ShiftStatus.closed if closed else p.ShiftStatus.open,
        close=close,
        updated_at=at(200) if closed else at(-60),
    )


def push_day(rig: Rig, qr: Pairing) -> Day:
    centro, polanco = rig.device(CENTRO), rig.device(POLANCO)
    tokens = {centro: give_token(rig, centro), polanco: give_token(rig, polanco)}
    cashier = rig.person("cashier")
    shift = a_shift(centro, CENTRO, cashier, closed=True)
    a = sold(rig, centro, cashier, shift.id, 11600, p.PaymentMethod.cash, tip=1000)
    b = sold(rig, centro, cashier, shift.id, 5800, p.PaymentMethod.card, t=40)
    cash_in = p.CashMovement(
        id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_in, amount=2000,
        reason_code="cambio", created_at=at(50), created_by=cashier, device_id=centro,
    )  # fmt: skip
    answer = rig.push(centro, orders=[a, b], shifts=[shift], cash=[cash_in], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    stray = sold(rig, polanco, cashier, shift.id, 9000, p.PaymentMethod.cash, location=POLANCO)
    polanco_shift = a_shift(polanco, POLANCO, cashier, closed=False)
    answer = rig.push(polanco, orders=[stray], shifts=[polanco_shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    return Day(
        rig=rig, qr=qr, centro=centro, polanco=polanco, tokens=tokens, cashier=cashier,
        shift=shift, a=a, b=b, stray=stray, cash_in=cash_in, polanco_shift=polanco_shift,
    )  # fmt: skip


@contextmanager
def restaurant(conn: psycopg.Connection[Any], db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    """The seed's restaurant as a push rig (here Centro, there Polanco) and its accounts."""
    item = conn.execute(
        """select id from public.menu_item
           where tenant_id = %s and is_active and kind <> 'modifier'
             and (location_id is null or location_id = %s)
           order by id limit 1""",
        (TENANT, CENTRO),
    ).fetchone()
    conn.rollback()
    assert item is not None, "the seed has a menu item at Centro"
    rig = Rig(conn=conn, db_url=db_url, tenant=TENANT, here=CENTRO, there=POLANCO, item=item[0])
    open_price(db_url, item[0], True)  # sold at any price a test picks, as in conftest's rig
    try:
        with pairing(db_url) as qr:
            yield rig, qr
    finally:
        rig.cleanup()
        open_price(db_url, item[0], False)


def gap(rig: Rig, order: UUID) -> str | None:
    """Why the order's sales facts are not whole (`pos_sales_gap.reason`), if they are not."""
    row = rig.conn.execute(
        "select reason from public.pos_sales_gap where tenant_id = %s and order_id = %s",
        (rig.tenant, order),
    ).fetchone()
    rig.conn.rollback()
    return None if row is None else str(row[0])
