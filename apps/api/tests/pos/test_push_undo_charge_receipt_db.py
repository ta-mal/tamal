"""#1334: a no-PIN "Deshacer cobro" that comes in a later push than its payment is judged by the
server's own receipt of the payment (`pos_payment.created_at`), not by the dates the tablet wrote.
Stored and flagged, never refused."""

import datetime as dt
from uuid import uuid4

import pytest
from push_rig import Rig, at

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag

pytestmark = pytest.mark.db


def charged_part(rig: Rig, tablet, cashier) -> p.Order:  # type: ignore[no-untyped-def]
    check = uuid4()
    lines = [rig.line(tablet, check, cashier, price=2800, qty="2")]
    shift = p.Shift(
        id=uuid4(), location_id=rig.here, device_id=tablet, business_date=at(0).date(),
        opened_at=at(-30), opened_by=cashier, opening_float=0,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip
    part = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash, amount=2800,
        created_at=at(5), created_by=cashier, device_id=tablet,
    )  # fmt: skip
    order = rig.order(tablet, cashier, lines, check=check, payments=[part])
    first = rig.push(tablet, orders=[order], shifts=[shift], sent=at(6))
    assert first.results[1].flags == [SyncFlag.identity_unverified]  # the rig proves no PIN
    return order


def undone(order: p.Order, cashier) -> p.Order:  # type: ignore[no-untyped-def]
    # `at` counts minutes: 5 seconds after the payment, by the tablet's clock.
    when = order.payments[0].created_at + dt.timedelta(seconds=5)
    back = p.PaymentReversal(at=when, by=cashier, reason_code="undo_charge")
    paid = order.payments[0].model_copy(update={"reversal": back})
    return order.model_copy(update={"payments": [paid], "updated_at": when})


def test_an_undo_received_an_hour_after_the_payment_needs_a_manager(rig: Rig) -> None:
    tablet, cashier = rig.device(), rig.person("cashier")
    order = charged_part(rig, tablet, cashier)
    # The reversal says 5 seconds after the payment; the server's clock says the payment is old.
    hour_later = dt.datetime.now(dt.UTC) + dt.timedelta(hours=1)
    answer = rig.push(tablet, orders=[undone(order, cashier)], sent=hour_later)
    flags = answer.results[0].flags
    assert SyncFlag.permission_missing in flags
    stored = rig.stored(order.id)
    assert stored is not None and stored.payments[0].reversal is not None  # stored, never refused


def test_an_honest_undo_stays_clean_when_the_order_is_pushed_again_later(rig: Rig) -> None:
    """From the receipts the database kept (payment and reversal), not from this push's clock."""
    tablet, cashier = rig.device(), rig.person("cashier")
    order = charged_part(rig, tablet, cashier)
    undo = undone(order, cashier)
    soon = dt.datetime.now(dt.UTC) + dt.timedelta(seconds=5)
    assert (
        SyncFlag.permission_missing
        not in rig.push(tablet, orders=[undo], sent=soon).results[0].flags
    )
    # The same order again two hours on (a second tablet, a retry): still clean.
    later = soon + dt.timedelta(hours=2)
    again = rig.push(tablet, orders=[undo], sent=later)
    assert SyncFlag.permission_missing not in again.results[0].flags


def test_an_undo_received_right_after_the_payment_is_clean(rig: Rig) -> None:
    tablet, cashier = rig.device(), rig.person("cashier")
    order = charged_part(rig, tablet, cashier)
    soon = dt.datetime.now(dt.UTC) + dt.timedelta(seconds=5)
    answer = rig.push(tablet, orders=[undone(order, cashier)], sent=soon)
    flags = answer.results[0].flags
    assert SyncFlag.permission_missing not in flags and SyncFlag.clock_skew not in flags
