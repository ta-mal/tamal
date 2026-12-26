"""TM-1602 (contract v0.125.0, proposed, recommended default), in the database.

- A hand-over made by a waiter who is neither its giver, its receiver nor a manager is stored,
  never refused: the server marks the event `unproven` and flags the order
  `hand_over_unverified`, and it moves no card tip, so a payout of the tip to its receiver is
  `tip_not_theirs`.
- An honest hand-over by the receiver moves the tip: a payout to her is clean.
"""

from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from shift_rig import SENT, Day
from test_closed_shift_cash_db import day
from test_tip_payout_db_1576 import CARD_TIP, _card_half, _movement, _open

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

__all__ = ["day"]  # the fixture, shared with the #1487 tests

TIP = p.CashMovementKind.tip_payout


def _handed(card: p.Order, frm: UUID, to: UUID, by: UUID) -> p.Order:
    """The card table handed from `frm` to `to` by `by`, before its card payment (minute 85)."""
    move = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.waiter_changed, at=at(70), by=by,
        device_id=card.device_id, data={"from": str(frm), "to": str(to)},
    )  # fmt: skip
    clocks = card.changed_at.model_copy(update={"assigned_to": at(70)})
    return card.model_copy(update={"assigned_to": to, "changed_at": clocks, "events": [move]})


def _payout_flags(rig: Rig, day: Day, movement: p.CashMovement, minute: int) -> list[str]:
    sessions = [rig.session(day.centro, day.cashier, at(minute))]
    answer = rig.push(day.centro, cash=[movement], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == movement.id]
    assert isinstance(result, PushResult) and result.outcome.value == "applied", result
    return list(result.flags)


@pytest.mark.db
def test_a_third_waiters_hand_over_is_stored_flagged_and_moves_no_tip(day: Day) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    ana, beto = rig.person("waiter"), rig.person("waiter")
    shift = _open(day)
    card = _handed(_card_half(rig, day.centro, waiter, shift.id), waiter, ana, beto)
    answer = rig.push(day.centro, orders=[card], shifts=[shift], sent=SENT)
    (result,) = [r for r in answer.results if r.id == card.id]
    assert isinstance(result, PushResult) and result.outcome.value == "applied", result
    assert "hand_over_unverified" in result.flags
    held = rig.stored(card.id)
    assert held is not None and "hand_over_unverified" in held.flags
    assert [e.unproven for e in held.events if e.kind is p.OrderEventKind.waiter_changed] == [True]
    pay = card.payments[0].id
    to_ana = _movement(shift, TIP, CARD_TIP, ana, day.cashier, pay, 100)
    assert _payout_flags(rig, day, to_ana, 95) == ["tip_not_theirs"]

    # the receiver's own hand-over of another table moves its tip: a payout to her is clean
    honest = _handed(_card_half(rig, day.centro, waiter, shift.id), waiter, ana, ana)
    answer = rig.push(day.centro, orders=[honest], sent=SENT)
    (result,) = [r for r in answer.results if r.id == honest.id]
    assert isinstance(result, PushResult) and "hand_over_unverified" not in result.flags, result
    to_her = _movement(shift, TIP, CARD_TIP, ana, day.cashier, honest.payments[0].id, 110)
    assert _payout_flags(rig, day, to_her, 105) == []
