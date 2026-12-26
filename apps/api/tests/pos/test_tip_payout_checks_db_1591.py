"""TM-1591 (contract v0.123.0, proposed, recommended default), in the database.

- A payout of a waiter's card tip to someone else (here the cashier herself) is stored, never
  refused, and flagged `tip_not_theirs` and `tip_paid_self`; it is no payout of her tip, so the
  cashier's honest payout to her after it is stored with no flag.
- A payout whose amount is not the tip it names is flagged `tip_amount_mismatch`.
- A payout naming her cash payment never makes the cashier's later receipt of that cash
  `duplicate_hand_in`: payouts and receipts are matched apart.
"""

from uuid import UUID

import pytest
from push_rig import Rig, at
from shift_rig import SENT, Day
from test_closed_shift_cash_db import day
from test_tip_payout_db_1576 import CARD_TIP, SALE, _card_half, _cash_sale, _movement, _open

from mermia_api.pos import push_store
from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

__all__ = ["day"]  # the fixture, shared with the #1487 tests

TIP = p.CashMovementKind.tip_payout


def _flags(rig: Rig, day: Day, movement: p.CashMovement, minute: int) -> list[str]:
    sessions = [rig.session(day.centro, day.cashier, at(minute))]
    answer = rig.push(day.centro, cash=[movement], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == movement.id]
    assert isinstance(result, PushResult) and result.outcome.value == "applied", result
    return list(result.flags)


@pytest.mark.db
def test_a_payout_of_her_tip_to_the_cashier_is_flagged_and_her_real_one_is_not(day: Day) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    shift = _open(day)
    card = _card_half(rig, day.centro, waiter, shift.id)
    answer = rig.push(day.centro, orders=[card], shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    pay = card.payments[0].id

    to_self = _movement(shift, TIP, CARD_TIP, day.cashier, day.cashier, pay, 100)
    assert _flags(rig, day, to_self, 95) == ["tip_not_theirs", "tip_paid_self"]
    honest = _movement(shift, TIP, CARD_TIP, waiter, day.cashier, pay, 110)
    assert _flags(rig, day, honest, 105) == []
    # a second honest payout of the same tip is still a second one
    again = _movement(shift, TIP, CARD_TIP, waiter, day.cashier, pay, 120)
    assert _flags(rig, day, again, 115) == ["duplicate_hand_in"]


@pytest.mark.db
def test_a_payout_of_more_than_the_tip_is_flagged(day: Day) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    shift = _open(day)
    card = _card_half(rig, day.centro, waiter, shift.id)
    rig.push(day.centro, orders=[card], shifts=[shift], sent=SENT)
    more = _movement(shift, TIP, CARD_TIP + 5000, waiter, day.cashier, card.payments[0].id, 100)
    assert _flags(rig, day, more, 95) == ["tip_amount_mismatch"]


@pytest.mark.db
def test_a_payment_past_the_push_limit_cannot_hide_a_payout(
    day: Day, monkeypatch: pytest.MonkeyPatch
) -> None:
    # security review round 2: made-up ids sorting first push Pedro's real one past the limit
    monkeypatch.setattr(push_store, "MAX_TIP_PAYMENTS", 1)
    rig, waiter = day.rig, day.rig.person("waiter")
    shift = _open(day)
    card = _card_half(rig, day.centro, waiter, shift.id)
    rig.push(day.centro, orders=[card], shifts=[shift], sent=SENT)
    exact = _movement(shift, TIP, CARD_TIP, waiter, day.cashier, card.payments[0].id, 100)
    exact = exact.model_copy(update={"covers_payment_ids": [UUID(int=1), card.payments[0].id]})
    assert _flags(rig, day, exact, 95) == ["tip_amount_mismatch"]


@pytest.mark.db
def test_a_payout_naming_her_cash_never_makes_the_receipt_of_it_a_second_one(day: Day) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    shift = _open(day)
    cash = _cash_sale(rig, day.centro, waiter, shift.id)
    rig.push(day.centro, orders=[cash], shifts=[shift], sent=SENT)
    pay = cash.payments[0].id
    odd = _movement(shift, TIP, 1000, waiter, day.cashier, pay, 100)
    assert _flags(rig, day, odd, 95) == ["tip_not_theirs"]  # its amount is that cash's tip
    receipt = _movement(shift, p.CashMovementKind.cash_in, SALE, waiter, day.cashier, pay, 110)
    assert _flags(rig, day, receipt, 105) == []
