"""TM-1656 (contract v0.137.0, proposed, recommended default "retiro-fuerte", waiter loop r19), in
the database.

- A drop to the safe is a `withdrawal` with the reason `safe_drop`: stored with no flag when the
  cashier makes it, it lowers the drawer's expected cash ("Debía haber") by its amount, and the
  corte sums it apart from a bank deposit (`ShiftReport.safe_drops`).
- The server checks who may take cash out: a waiter's drop alone is stored and flagged
  `permission_missing`; with a manager's real PIN proof it is not; a proof the manager made for
  another movement, another kind or another reason does not stand behind it.
- A drop of more than the drawer holds is stored, never refused, and the corte flags it
  (`safe_drops_over`); the corte is the same whether a sale another register device rang into
  the drawer arrives before or after the drop.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO
from push_rig import T0, Rig, at, verifier_key
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import day

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SAFE_DROP_REASON
from tamal_contracts.sync import PushResponse

__all__ = ["day"]  # the fixture, shared with the #1487 tests

FLOAT = 50000


def _open(day: Day, device: UUID) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=device, business_date=T0.date(),
        opened_at=at(-50), opened_by=day.cashier, opening_float=FLOAT,
        status=p.ShiftStatus.open, updated_at=at(-50),
    )  # fmt: skip


def _move(
    shift: p.Shift, amount: int, by: UUID, minute: int, *,
    kind: p.CashMovementKind = p.CashMovementKind.withdrawal, reason: str = SAFE_DROP_REASON,
) -> p.CashMovement:  # fmt: skip
    return p.CashMovement(
        id=uuid4(), shift_id=shift.id, kind=kind, amount=amount, reason_code=reason,
        created_at=at(minute), created_by=by, device_id=shift.device_id,
    )  # fmt: skip


def _allowed(
    rig: Rig, drop: p.CashMovement, manager: UUID, *, signed_kind: str,
    signed_reason: str | None = None,
) -> p.CashMovement:  # fmt: skip
    """`drop` allowed by `manager`'s PIN typed on its device; the proof signs `signed_kind` and
    `signed_reason` (the drop's own reason when None)."""
    key = pin.proof_key(verifier_key(rig.salts[drop.device_id]), rig.pin_keys[manager])
    reason = drop.reason_code if signed_reason is None else signed_reason
    message = pin.cash_movement_authorization_message(
        manager, drop.device_id, drop.id, drop.created_at, signed_kind, drop.amount,
        shift_id=drop.shift_id, created_by=drop.created_by, reason_code=reason,
    )  # fmt: skip
    return drop.model_copy(
        update={"authorized_by": manager, "authorization_proof": pin.prove(key, message)}
    )


def _cash_sale(rig: Rig, device: UUID, by: UUID, shift: p.Shift, amount: int) -> p.Order:
    """A sale rung on `device`, paid in cash into `shift`'s drawer: closed."""
    check = uuid4()
    order = rig.order(device, by, [rig.line(device, check, by, price=amount, t=60)],
                      check=check, t=60)  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash,
        amount=amount, tip=0, created_at=at(80), created_by=by, device_id=device,
    )  # fmt: skip
    return edited(order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(81),
                  updated_at=at(81))  # fmt: skip


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    """The server's corte, read by the Centro tablet (any register of the location may), or by
    the owner while the shift is open (#1666, the blind count)."""
    seen = day.report_get(day.centro, shift.id)
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


def _flags(answer: PushResponse, movement: p.CashMovement) -> list[str]:
    (result,) = [r for r in answer.results if r.id == movement.id]
    assert result.outcome.value == "applied", result
    return list(result.flags)


@pytest.mark.db
def test_a_drop_lowers_the_drawer_and_the_corte_sums_it_apart_from_a_deposit(day: Day) -> None:
    rig, device = day.rig, day.centro
    shift = _open(day, device)
    answer = rig.push(device, shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    deposit = _move(shift, 10000, day.cashier, 90, kind=p.CashMovementKind.cash_out,
                    reason="bank_deposit")  # fmt: skip
    drop = _move(shift, 20000, day.cashier, 95)
    sessions = [rig.session(device, day.cashier, at(85))]
    answer = rig.push(device, cash=[deposit, drop], sessions=sessions, sent=SENT)
    assert _flags(answer, drop) == []
    report = _report(day, shift)
    # 500.00 float - 100.00 to the bank - 200.00 to the safe = 200.00
    assert report.expected_cash == FLOAT - 10000 - 20000
    assert report.safe_drops == 20000
    assert report.safe_drops_over == 0
    assert {m.id for m in report.cash_movements} == {deposit.id, drop.id}


@pytest.mark.db
def test_a_drop_needs_the_cash_permission_and_a_managers_real_pin(day: Day) -> None:
    rig, device = day.rig, day.centro
    waiter, manager = rig.person("waiter"), rig.person("manager")
    shift = _open(day, device)
    rig.push(device, shifts=[shift], sent=SENT)
    sessions = [rig.session(device, waiter, at(85)), rig.session(device, manager, at(85))]
    alone = _move(shift, 10000, waiter, 90)
    allowed = _allowed(rig, _move(shift, 10000, waiter, 91), manager, signed_kind="withdrawal")
    # the manager's PIN for a cash out, moved onto a drop: it signs another kind of movement
    moved = _allowed(rig, _move(shift, 10000, waiter, 92), manager, signed_kind="cash_out")
    # the manager's real PIN for a withdrawal to the bank, copied onto a drop of the same amount
    deposit = _allowed(rig, _move(shift, 10000, waiter, 93, reason="bank_deposit"), manager,
                       signed_kind="withdrawal")  # fmt: skip
    copied = _move(shift, 10000, waiter, 94).model_copy(
        update={"authorized_by": manager, "authorization_proof": deposit.authorization_proof}
    )
    # the same movement the manager allowed as a withdrawal to the bank, pushed as a drop: the
    # proof signs the reason, so it does not stand behind the drop
    relabelled = _allowed(rig, _move(shift, 5000, waiter, 95), manager, signed_kind="withdrawal",
                          signed_reason="bank_deposit")  # fmt: skip
    cash = [alone, allowed, moved, deposit, copied, relabelled]
    answer = rig.push(device, cash=cash, sessions=sessions, sent=SENT)
    assert "permission_missing" in _flags(answer, alone)
    assert _flags(answer, allowed) == []
    assert _flags(answer, deposit) == []
    for borrowed in (moved, copied, relabelled):
        assert "identity_unverified" in _flags(answer, borrowed)
    # every one is stored and its cash left the drawer; the bank withdrawal is no drop
    report = _report(day, shift)
    assert report.safe_drops == 45000
    assert report.expected_cash == FLOAT - 55000


@pytest.mark.db
def test_an_over_drop_is_stored_and_flagged_whichever_arrives_first(day: Day) -> None:
    rig = day.rig
    phone = rig.device(CENTRO)  # a second register device rings a sale into each drawer
    reports: list[p.ShiftReport] = []
    for drop_first in (True, False):
        register = rig.device(CENTRO)
        shift = _open(day, register)
        rig.push(register, shifts=[shift], sent=SENT)
        # 500.00 float, 600.00 to the safe: 100.00 more than the drawer held
        drop = _move(shift, 60000, day.cashier, 70)
        sale = _cash_sale(rig, phone, day.cashier, shift, 5000)
        sessions = [rig.session(register, day.cashier, at(65))]

        def push_drop(register: UUID = register, drop: p.CashMovement = drop,
                      sessions: list[p.PinSession] = sessions) -> None:  # fmt: skip
            answer = rig.push(register, cash=[drop], sessions=sessions, sent=SENT)
            assert _flags(answer, drop) == []  # stored, never refused

        def push_sale(sale: p.Order = sale) -> None:
            answer = rig.push(phone, orders=[sale], sent=SENT)
            assert all(r.code is None for r in answer.results), answer

        for push in (push_drop, push_sale) if drop_first else (push_sale, push_drop):
            push()
        reports.append(_report(day, shift))
    for report in reports:
        # 500.00 - 600.00 + 50.00 = -50.00: the drops left the drawer 50.00 below zero
        assert report.expected_cash == -5000
        assert report.safe_drops == 60000
        assert report.safe_drops_over == 5000
