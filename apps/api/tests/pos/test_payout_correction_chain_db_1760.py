"""TM-1760 (proposed, recommended default "corrige-su-cajon"), in the database: follow-ups of
#1758 ("pago-sin-corregir", a tip payout is never corrected).

- A correction of a correction of a payout is flagged `tip_amount_mismatch` though the middle
  link arrived before the payout (the push reads the chain the server holds,
  `push_store.load_corrected`); stored, never refused, in no drawer.
- A correction written in another drawer than its payout's, pushed before the payout, counts in
  no drawer: a correction counts only when it corrects a movement of its own drawer.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO, OWNER
from push_rig import at
from shift_rig import SENT, Day, a_shift
from test_closed_shift_cash_db import day
from test_tip_payout_db_1576 import CARD_TIP, FLOAT, _card_half, _movement, _open, _report

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _fix(of: UUID, shift: p.Shift, amount: int, by: UUID, minute: int) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.correction, amount=amount,
        reason_code="counted_wrong", corrects_id=of, created_at=at(minute), created_by=by,
        device_id=shift.device_id,
    )  # fmt: skip


def _flags(day: Day, device: UUID, movement: p.CashMovement, minute: int) -> list[str]:
    sessions = [day.rig.session(device, day.cashier, at(minute))]
    answer = day.rig.push(device, cash=[movement], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == movement.id]
    assert isinstance(result, PushResult) and result.outcome.value == "applied", result
    return list(result.flags)


@pytest.mark.db
def test_a_chained_correction_whose_middle_link_came_first_is_flagged(day: Day) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    shift = _open(day)
    card = _card_half(rig, day.centro, waiter, shift.id)
    rig.push(day.centro, orders=[card], shifts=[shift], sent=SENT)
    payout = _movement(
        shift, p.CashMovementKind.tip_payout, CARD_TIP, waiter, day.cashier, card.payments[0].id,
        100,
    )  # fmt: skip
    first = _fix(payout.id, shift, 5000, day.cashier, 101)
    assert _flags(day, day.centro, first, 96) == ["permission_missing"]  # no payout held yet
    assert _flags(day, day.centro, payout, 97) == []
    second = _fix(first.id, shift, -20000, day.cashier, 102)
    assert _flags(day, day.centro, second, 98) == ["tip_amount_mismatch"]
    assert _report(day, shift).expected_cash == FLOAT - CARD_TIP


@pytest.mark.db
def test_a_correction_in_another_drawer_before_its_payout_counts_nowhere(day: Day) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    shift = _open(day)
    card = _card_half(rig, day.centro, waiter, shift.id)
    rig.push(day.centro, orders=[card], shifts=[shift], sent=SENT)
    other = rig.device(CENTRO)
    there = a_shift(other, CENTRO, day.cashier, closed=False)
    answer = rig.push(other, shifts=[there], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    payout = _movement(
        shift, p.CashMovementKind.tip_payout, CARD_TIP, waiter, day.cashier, card.payments[0].id,
        100,
    )  # fmt: skip
    forged = _fix(payout.id, there, CARD_TIP + 5000, day.cashier, 101)
    assert _flags(day, other, forged, 96) == ["permission_missing"]
    assert _flags(day, day.centro, payout, 97) == []
    seen = day.user_get(OWNER, f"/v1/shifts/{there.id}")
    assert seen.status_code == 200, seen.text
    assert p.ShiftReport.model_validate(seen.json()).expected_cash == there.opening_float
    assert _report(day, shift).expected_cash == FLOAT - CARD_TIP


@pytest.mark.db
def test_a_cashiers_correction_of_another_drawers_cash_out_is_a_managers(day: Day) -> None:
    """Skeptic review round 1: it counts in no drawer nor expense, so it is marked for a manager."""
    rig = day.rig
    shift = _open(day)
    rig.push(day.centro, shifts=[shift], sent=SENT)
    other = rig.device(CENTRO)
    there = a_shift(other, CENTRO, day.cashier, closed=False)
    rig.push(other, shifts=[there], sent=SENT)
    out = p.CashMovement(
        id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_out, amount=2000,
        reason_code="compras", created_at=at(100), created_by=day.cashier, device_id=day.centro,
    )  # fmt: skip
    assert _flags(day, day.centro, out, 95) == []
    away = _fix(out.id, there, 500, day.cashier, 101)
    assert _flags(day, other, away, 96) == ["permission_missing"]
    assert _report(day, shift).expected_cash == FLOAT - 2000
    expense = rig.conn.execute(
        "select amount from public.expense where cash_movement_id = %s", (out.id,)
    ).fetchone()
    assert expense is not None and expense[0] == 2000
