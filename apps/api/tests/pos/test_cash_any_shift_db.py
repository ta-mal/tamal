"""TM-1511 (contract v0.98.0, proposed), in the database: a cashier receives a waiter's at-table
cash charged in ANOTHER open shift of the location.

- The receipt is a `cash_in` in the receiving shift B naming the waiter, the shift A the cash was
  charged in (`from_shift_id`) and the payments (`covers_payment_ids`): stored without
  `permission_missing` or `duplicate_hand_in`; A's report shows her pending 0 and A's expected
  cash unchanged; B's drawer holds the cash and B has no hand-in for her.
- A second receipt of the same payment (A's own cashier, in A) is stored and flagged.
- A cross receipt naming another location's shift is refused `wrong_location`.
- The snapshot carries the receipt after B closed.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO
from push_rig import T0, at
from shift_rig import SENT, Day
from test_closed_shift_cash_db import LEFT, _hand_in, _snapshot, _table_sale, day

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _open_shift(day: Day, by: UUID, minute: int, float_: int) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=day.centro, business_date=T0.date(),
        opened_at=at(minute), opened_by=by, opening_float=float_,
        status=p.ShiftStatus.open, updated_at=at(minute),
    )  # fmt: skip


def _receipt(
    into: p.Shift, waiter: UUID, by: UUID, pay: UUID, source: UUID | None
) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=into.id, kind=p.CashMovementKind.cash_in, amount=LEFT,
        reason_code="waiter_hand_in", from_staff_id=waiter, from_shift_id=source,
        covers_payment_ids=[pay], created_at=at(140), created_by=by, device_id=day_device(into),
    )  # fmt: skip


def day_device(shift: p.Shift) -> UUID:
    return shift.device_id


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


def _two_shifts(day: Day, waiter: UUID) -> tuple[p.Shift, p.Shift, p.Payment]:
    """A (older) and B, both open at Centro, and a waiter's at-table cash charged into A."""
    manager = day.rig.person("manager")
    a = _open_shift(day, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    b = _open_shift(day, day.cashier, 130, 50000)
    answer = day.rig.push(day.centro, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    return a, b, sale.payments[0]


@pytest.mark.db
def test_a_cashier_receives_a_waiters_cash_charged_in_another_open_shift(day: Day) -> None:
    waiter = day.rig.person("waiter")
    a, b, pay = _two_shifts(day, waiter)
    before = _report(day, a)
    assert _hand_in(day, a, waiter).pending == LEFT

    cross = _receipt(b, waiter, day.cashier, pay.id, a.id)
    (result,) = day.rig.push(day.centro, cash=[cross], sent=SENT).results
    assert result.outcome.value == "applied", result
    assert p.SyncFlag.permission_missing not in result.flags
    assert p.SyncFlag.duplicate_hand_in not in result.flags

    after = _report(day, a)
    assert _hand_in(day, a, waiter).pending == 0
    assert after.expected_cash == before.expected_cash
    in_b = _report(day, b)
    assert in_b.expected_cash == b.opening_float + LEFT
    assert [h for h in in_b.hand_ins if h.staff_id == waiter] == []


@pytest.mark.db
def test_a_second_receipt_of_the_same_payment_is_stored_and_flagged(day: Day) -> None:
    waiter = day.rig.person("waiter")
    a, b, pay = _two_shifts(day, waiter)
    first = _receipt(b, waiter, day.cashier, pay.id, a.id)
    (result,) = day.rig.push(day.centro, cash=[first], sent=SENT).results
    assert p.SyncFlag.duplicate_hand_in not in result.flags

    own = _receipt(a, waiter, day.cashier, pay.id, None)  # A's own cashier, in A
    (result,) = day.rig.push(day.centro, cash=[own], sent=SENT).results
    assert result.outcome.value == "applied", result
    assert p.SyncFlag.duplicate_hand_in in result.flags


@pytest.mark.db
def test_a_cross_receipt_naming_another_locations_shift_is_refused(day: Day) -> None:
    waiter = day.rig.person("waiter")
    _, b, pay = _two_shifts(day, waiter)
    cross = _receipt(b, waiter, day.cashier, pay.id, day.polanco_shift.id)
    (result,) = day.rig.push(day.centro, cash=[cross], sent=SENT).results
    assert result.outcome.value == "rejected", result
    assert result.code is not None and result.code.value == "wrong_location", result


@pytest.mark.db
def test_the_snapshot_after_the_receiving_shift_closed_still_carries_the_receipt(day: Day) -> None:
    waiter = day.rig.person("waiter")
    a, b, pay = _two_shifts(day, waiter)
    cross = _receipt(b, waiter, day.cashier, pay.id, a.id)
    day.rig.push(day.centro, cash=[cross], sent=SENT)
    close = p.ShiftClose(
        at=at(160), by=day.cashier, counted_cash=50000 + LEFT, expected_cash=50000 + LEFT,
        difference=0, opening_float=b.opening_float,
    )  # fmt: skip
    done = b.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(160)}
    )
    answer = day.rig.push(day.centro, shifts=[done], sent=SENT)
    assert all(r.code is None for r in answer.results), answer

    kept = {m.id: m for m in _snapshot(day).cash_movements}
    assert cross.id in kept
    assert kept[cross.id].from_shift_id == a.id
