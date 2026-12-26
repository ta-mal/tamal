"""TM-1592 (contract v0.136.0, proposed, recommended default "pagada-sin-ganar"), in the database.

- A card payment refunded after the cashier paid its tip to the waiter is stored, never refused,
  and the tip stays paid: the server's corte owes it to nobody, keeps the payout in the drawer's
  cash out, and lists the tip as paid but no longer earned (`tips_paid_reversed_items`) with the
  waiter's name, for a manager to decide.
- A refund that reaches the server before the payout ends with the same corte; that payout is
  still stored and flagged `tip_not_theirs` on arrival (#1632).
"""

from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import day
from test_drawer_cash_tips_db_1632 import _push
from test_tip_payout_db_1576 import FLOAT, _movement, _open, _report

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests

SALE, TIP = 20000, 3000
PAYOUT = p.CashMovementKind.tip_payout


def _card(rig: Rig, device: UUID, waiter: UUID, shift: UUID) -> p.Order:
    """Her table, paid by card with a tip: closed."""
    check = uuid4()
    order = rig.order(device, waiter, [rig.line(device, check, waiter, price=SALE, t=60)],
                      check=check, t=60)  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.card, amount=SALE,
        tip=TIP, created_at=at(80), created_by=waiter, device_id=device,
    )  # fmt: skip
    return edited(order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(81),
                  updated_at=at(81))  # fmt: skip


def _refunded(sale: p.Order, by: UUID, manager: UUID, minute: int) -> p.Order:
    back = p.PaymentReversal(
        at=at(minute), by=by, authorized_by=manager, reason_code="charged_wrong"
    )
    return edited(
        sale, payments=[sale.payments[0].model_copy(update={"reversal": back})],
        updated_at=at(minute),
    )  # fmt: skip


@pytest.mark.db
def test_a_card_refund_after_the_payout_is_listed_as_paid_but_no_longer_earned(day: Day) -> None:
    rig, waiter, manager = day.rig, day.rig.person("waiter"), day.rig.person("manager")
    shift = _open(day)
    sale = _card(rig, day.centro, waiter, shift.id)
    answer = rig.push(day.centro, orders=[sale], shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    payout = _movement(shift, PAYOUT, TIP, waiter, day.cashier, sale.payments[0].id, 100)
    assert _push(rig, day, payout, 95) == []
    paid = _report(day, shift)
    assert (paid.tips_owed_to_waiters, paid.tips_paid_reversed) == (0, 0)

    answer = rig.push(day.centro, orders=[_refunded(sale, day.cashier, manager, 120)], sent=SENT)
    (result,) = [r for r in answer.results if r.id == sale.id]
    assert result.outcome.value in {"applied", "merged"}, result
    after = _report(day, shift)
    assert after.tips_paid_reversed == TIP
    (row,) = after.tips_paid_reversed_items
    assert (row.payment_id, row.staff_id, row.payout_id, row.tip, row.method) == (
        sale.payments[0].id, waiter, payout.id, TIP, p.PaymentMethod.card,
    )  # fmt: skip
    assert waiter in after.staff_names  # the corte can name her
    # never owed again, never taken back: the payout stays in the drawer's cash out
    assert (after.tips_owed_to_waiters, after.tips_paid_to_waiters) == (0, TIP)
    assert after.expected_cash == FLOAT - TIP


@pytest.mark.db
def test_a_refund_that_arrives_first_ends_the_same_and_flags_the_payout(day: Day) -> None:
    rig, waiter, manager = day.rig, day.rig.person("waiter"), day.rig.person("manager")
    shift = _open(day)
    sale = _card(rig, day.centro, waiter, shift.id)
    refunded = _refunded(sale, day.cashier, manager, 90)
    answer = rig.push(day.centro, orders=[refunded], shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    payout = _movement(shift, PAYOUT, TIP, waiter, day.cashier, sale.payments[0].id, 100)
    assert _push(rig, day, payout, 95) == ["tip_not_theirs"]
    report = _report(day, shift)
    assert report.tips_paid_reversed == TIP
    assert [r.payout_id for r in report.tips_paid_reversed_items] == [payout.id]
    assert (report.tips_owed_to_waiters, report.tips_paid_to_waiters) == (0, TIP)


@pytest.mark.db
def test_a_payout_from_another_drawer_is_listed_and_named_on_the_payments_corte(day: Day) -> None:
    """Skeptic review round 1: the tip of a payment charged into one drawer, paid by another,
    then refunded, is listed on the corte of the payment's drawer, and that corte can name her
    (the server reads the other drawers' payouts of its orders)."""
    rig, waiter, manager = day.rig, day.rig.person("waiter"), day.rig.person("manager")
    shift, other = _open(day), _open(day)
    sale = _card(rig, day.centro, waiter, shift.id)
    answer = rig.push(day.centro, orders=[sale], shifts=[shift, other], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    elsewhere = _movement(other, PAYOUT, TIP, waiter, day.cashier, sale.payments[0].id, 100)
    assert _push(rig, day, elsewhere, 95) == []
    rig.push(day.centro, orders=[_refunded(sale, day.cashier, manager, 120)], sent=SENT)
    report = _report(day, shift)
    assert [(r.staff_id, r.payout_id) for r in report.tips_paid_reversed_items] == [
        (waiter, elsewhere.id)
    ]
    assert waiter in report.staff_names
    assert _report(day, other).tips_paid_reversed_items == []
