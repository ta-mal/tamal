"""#1810 (contract v0.203.0, proposed, recommended default "corregir-cambio"), in the database.

"Corregir cambio" on a paid cash sale is a `change_corrected` event pushed like any other fact.
Mariana (the cashier) sells a $45.00 beer paid with $100.00 ($55.00 change due) and gives $5.00:

- her own correction while the server holds her shift open is stored clean, and the corte
  expects $50.00 more, lists it, and her close at $595.00 reads no difference;
- once the server holds the shift closed, hers is stored, marked `unproven`, flagged
  `permission_missing` and counts nowhere, whatever the tablet's clock says; a manager's PIN
  (`pos.reopen`, proven) corrects it after the corte;
- another cashier's, without a PIN, is marked the same way.
Fixed clocks (`push_rig.at`); the migration is 20261228140000.
"""

from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at, verifier_key
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import day
from test_tip_payout_db_1576 import FLOAT, _open

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

__all__ = ["day"]  # the fixture, shared with the #1487 tests
pytestmark = pytest.mark.db

BEER, TENDERED = 4500, 10000


def _beer(rig: Rig, device: UUID, by: UUID, shift: UUID) -> p.Order:
    check = uuid4()
    order = rig.order(device, by, [rig.line(device, check, by, price=BEER, t=0)], check=check, t=0)
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.cash, amount=BEER,
        tendered=TENDERED, change=TENDERED - BEER, created_at=at(20), created_by=by,
        device_id=device,
    )  # fmt: skip
    return edited(
        order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(22),
        updated_at=at(22),
    )  # fmt: skip


def _fix(
    rig: Rig, bill: p.Order, device: UUID, by: UUID, given: int, *, t: float,
    manager: UUID | None = None, signed: int | None = None,
) -> p.Order:  # fmt: skip
    """`signed`: the change given the manager's proof signs, when not the one written."""
    pay = bill.payments[0]
    data = p.ChangeFixData(payment_id=pay.id, shift_id=pay.shift_id, change_given=given, cycle=0)
    event_id = uuid4()
    proof = None
    if manager is not None:
        key = pin.proof_key(verifier_key(rig.salts[device]), rig.pin_keys[manager])
        message = pin.change_fix_authorization_message(
            manager, device, event_id, at(t), order_id=bill.id, cycle=0, payment_id=pay.id,
            shift_id=pay.shift_id, change_given=signed if signed is not None else given,
        )  # fmt: skip
        proof = pin.prove(key, message)
    event = p.OrderEvent(
        id=event_id, kind=p.OrderEventKind.change_corrected, at=at(t), by=by,
        authorized_by=manager, authorization_proof=proof, device_id=device,
        reason_code="change_fix", data=data.model_dump(mode="json"),
    )  # fmt: skip
    return edited(bill, events=[*bill.events, event], updated_at=at(t))


def _push(day: Day, order: p.Order, *who: UUID, start: float, **docs: Any) -> PushResult:
    rig = day.rig
    sessions = [rig.session(day.centro, w, at(start)) for w in who]
    answer = rig.push(day.centro, orders=[order], sessions=sessions, sent=SENT, **docs)
    (result,) = [r for r in answer.results if r.id == order.id]
    assert isinstance(result, PushResult) and result.code is None, result
    return result


def _close(day: Day, shift: p.Shift, counted: int, minute: float) -> p.Shift:
    close = p.ShiftClose(
        at=at(minute), by=day.cashier, counted_cash=counted, expected_cash=counted,
        difference=0, opening_float=shift.opening_float,
    )  # fmt: skip
    done = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(minute)}
    )
    answer = day.rig.push(day.centro, shifts=[done], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    return done


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.report_get(day.centro, shift.id)
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


def test_her_own_correction_in_the_open_shift_counts_and_the_corte_cuadra(day: Day) -> None:
    rig, cashier = day.rig, day.cashier
    shift = _open(day)
    bill = _beer(rig, day.centro, cashier, shift.id)
    _push(day, bill, cashier, start=-60, shifts=[shift])
    assert _report(day, shift).expected_cash == FLOAT + BEER
    result = _push(day, _fix(rig, bill, day.centro, cashier, 500, t=40), cashier, start=-60)
    assert p.SyncFlag.permission_missing not in result.flags
    report = _report(day, shift)
    assert report.expected_cash == FLOAT + BEER + 5000
    assert report.change_fixed == 5000
    (row,) = report.change_fix_items
    assert (row.change, row.change_given, row.difference, row.by, row.counted) == (
        5500, 500, 5000, cashier, True
    )  # fmt: skip
    closed = _report(day, _close(day, shift, FLOAT + BEER + 5000, 100))
    assert closed.difference == 0


def test_after_the_server_holds_the_shift_closed_she_needs_a_manager(day: Day) -> None:
    rig, cashier = day.rig, day.cashier
    manager = rig.person("manager")
    shift = _open(day)
    bill = _beer(rig, day.centro, cashier, shift.id)
    _push(day, bill, cashier, start=-60, shifts=[shift])
    shift = _close(day, shift, FLOAT + BEER + 5000, 100)
    # dated inside the shift on her tablet: the server held it closed, so it is marked
    late = _fix(rig, bill, day.centro, cashier, 500, t=40)
    result = _push(day, late, cashier, start=-60)
    assert p.SyncFlag.permission_missing in result.flags
    report = _report(day, shift)
    assert report.expected_cash == FLOAT + BEER
    assert [(r.counted, r.difference) for r in report.change_fix_items] == [(False, 0)]
    assert report.difference == 5000
    # a manager's PIN corrects it after the corte: the corte now reads no difference
    fixed = _fix(rig, late, day.centro, cashier, 500, t=150, manager=manager)
    _push(day, fixed, cashier, manager, start=120)
    report = _report(day, shift)
    assert report.expected_cash == FLOAT + BEER + 5000
    assert report.difference == 0
    assert sorted((r.counted, r.authorized_by) for r in report.change_fix_items) == [
        (False, None), (True, manager)
    ]  # fmt: skip


def test_a_push_that_leaves_out_the_payment_still_meets_the_closed_shift(day: Day) -> None:
    """#1810 security review: the server stores the payment, so a changed tablet could push the
    bill with no payments and only the new correction; the shift it names is still loaded."""
    rig, cashier = day.rig, day.cashier
    shift = _open(day)
    bill = _beer(rig, day.centro, cashier, shift.id)
    _push(day, bill, cashier, start=-60, shifts=[shift])
    shift = _close(day, shift, FLOAT + BEER, 100)
    late = edited(_fix(rig, bill, day.centro, cashier, 500, t=40), payments=[])
    result = _push(day, late, cashier, start=-60)
    assert p.SyncFlag.permission_missing in result.flags
    report = _report(day, shift)
    assert report.expected_cash == FLOAT + BEER
    assert [(r.counted, r.difference) for r in report.change_fix_items] == [(False, 0)]


def test_a_managers_proof_for_another_amount_does_not_count(day: Day) -> None:
    rig, cashier = day.rig, day.cashier
    manager = rig.person("manager")
    shift = _open(day)
    bill = _beer(rig, day.centro, cashier, shift.id)
    _push(day, bill, cashier, start=-60, shifts=[shift])
    shift = _close(day, shift, FLOAT + BEER, 100)
    # the manager allowed "gave $50.00"; the tablet wrote "gave $0.00"
    forged = _fix(rig, bill, day.centro, cashier, 0, t=150, manager=manager, signed=5000)
    result = _push(day, forged, cashier, manager, start=120)
    assert p.SyncFlag.permission_missing in result.flags
    assert _report(day, shift).expected_cash == FLOAT + BEER


def test_another_cashiers_correction_with_no_pin_counts_nowhere(day: Day) -> None:
    rig, cashier = day.rig, day.cashier
    other = rig.person("cashier")
    shift = _open(day)
    bill = _beer(rig, day.centro, cashier, shift.id)
    _push(day, bill, cashier, start=-60, shifts=[shift])
    result = _push(day, _fix(rig, bill, day.centro, other, 500, t=40), other, start=-60)
    assert p.SyncFlag.permission_missing in result.flags
    assert _report(day, shift).expected_cash == FLOAT + BEER
