"""#1829 (v0.247.0, proposed, recommended default "cambiar-forma-de-pago"), in the database.

"Cambiar forma de pago" on a closed bill is the payment's reversal (reason `change_method`) and a
new payment of the same check, amount and tip naming it (`replaces_payment_id`), pushed at once:

- with a manager's PIN it is stored with no flag, the bill stays closed, `replaces_payment_id`
  comes back on pull, and the drawer's corte moves the money from cash to card;
- a change no manager allowed is `permission_missing`; a cashier's reversal of a closed bill with
  no new payment is still `sync_conflict`; all are stored, never refused;
- one change pushed again changes nothing; two devices that both changed it offline end the same
  in either order: both new payments kept, the earliest reversal, the bill held.
Fixed clocks (`push_rig.at`); the migration is 20261229220000.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO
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

PRICE, TIP = 4800, 500


def _bill(rig: Rig, device: UUID, by: UUID, shift: UUID) -> p.Order:
    """One quesadilla ($48) paid in cash with a $5 tip, closed at 22."""
    check = uuid4()
    order = rig.order(device, by, [rig.line(device, check, by, price=PRICE)], check=check)
    assert order.totals.total == PRICE, order.totals
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.cash, amount=PRICE,
        tip=TIP, tendered=PRICE + TIP, change=0, created_at=at(20), created_by=by,
        device_id=device,
    )  # fmt: skip
    return edited(
        order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(22), updated_at=at(22)
    )


def _changed(
    rig: Rig,
    bill: p.Order,
    device: UUID,
    by: UUID,
    manager: UUID | None,
    shift: UUID,
    *,
    t: float = 60,
    new: bool = True,
    new_id: UUID | None = None,
) -> p.Order:
    """`bill`'s cash payment changed to card at `t` on `device`, allowed by `manager`'s PIN (the
    reversal's proof); `new=False` leaves the new payment out."""
    old = bill.payments[0]
    proof = None
    if manager is not None:
        key = pin.proof_key(verifier_key(rig.salts[device]), rig.pin_keys[manager])
        proof = pin.prove(
            key, pin.authorization_message(manager, device, "reversal", old.id, at(t))
        )
    back = p.PaymentReversal(
        at=at(t), by=by, authorized_by=manager, authorization_proof=proof,
        reason_code="change_method", device_id=device,
    )  # fmt: skip
    pays = [old.model_copy(update={"reversal": back})]
    if new:
        pays.append(
            p.Payment(
                id=new_id or uuid4(),
                check_id=old.check_id,
                shift_id=shift,
                method=p.PaymentMethod.card,
                amount=old.amount,
                tip=old.tip,
                created_at=old.created_at,
                created_by=by,
                device_id=device,
                replaces_payment_id=old.id,
            )
        )
    return edited(bill, payments=pays, updated_at=at(t))


def _push(
    day: Day,
    device: UUID,
    order: p.Order,
    *who: UUID,
    shifts: tuple[p.Shift, ...] = (),
    start: float = -5,
) -> PushResult:
    rig = day.rig
    sessions = [rig.session(device, w, at(start)) for w in who]
    answer = rig.push(device, orders=[order], shifts=shifts, sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == order.id]
    assert isinstance(result, PushResult) and result.code is None, result
    assert result.outcome.value in {"applied", "merged", "unchanged"}, result
    return result


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.report_get(day.centro, shift.id)
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


def _flags(result: PushResult) -> set[str]:
    return {f.value for f in result.flags}


def test_a_change_with_the_managers_pin_is_stored_clean_and_moves_the_money(day: Day) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, shifts=(shift,))
    assert _report(day, shift).expected_cash == FLOAT + PRICE + TIP

    result = _push(day, device, _changed(rig, bill, device, cashier, manager, shift.id), cashier)
    assert _flags(result) == set(), result
    stored = rig.stored(bill.id)
    assert stored is not None
    assert stored.status == p.OrderStatus.closed and stored.reopen_count == 0
    old, new = sorted(stored.payments, key=lambda x: x.replaces_payment_id is not None)
    assert old.reversal is not None and old.reversal.reason_code == "change_method"
    assert (new.replaces_payment_id, new.method, new.amount, new.tip) == (
        old.id, p.PaymentMethod.card, PRICE, TIP,
    )  # fmt: skip
    report = _report(day, shift)
    assert report.expected_cash == FLOAT
    (card,) = [m for m in report.by_method if m.method == p.PaymentMethod.card]
    assert (card.amount, card.tips) == (PRICE, TIP)


def test_a_manager_signed_in_later_changes_it_clean_dated_when_the_guest_paid(
    day: Day,
) -> None:
    # the new payment is dated the old one's instant (minute 20), before the manager's PIN
    # session (from minute 85): her session stands behind it at the reversal's `at`, not at 20
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, shifts=(shift,))
    later = 90
    change = _changed(rig, bill, device, manager, manager, shift.id, t=later)
    result = _push(day, device, change, manager, start=later - 5)
    assert _flags(result) == set(), result
    stored = rig.stored(bill.id)
    assert stored is not None
    (new,) = [x for x in stored.payments if x.replaces_payment_id is not None]
    assert new.created_at == bill.payments[0].created_at
    assert _report(day, shift).expected_cash == FLOAT


def test_a_second_payment_naming_the_same_one_gets_no_backdated_session(day: Day) -> None:
    # a forged push: one whole change plus another payment naming the same old one, dated before
    # the manager's session. Only the change's own new payment is looked up at the reversal's
    # `at`; the other is looked up at its own `created_at`, where nobody's session stands
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, shifts=(shift,))
    later = 90
    change = _changed(rig, bill, device, manager, manager, shift.id, t=later, new_id=UUID(int=1))
    extra = change.payments[-1].model_copy(
        update={"id": UUID(int=2**128 - 1), "amount": 100, "tip": 0, "created_at": at(5)}
    )
    forged = edited(change, payments=[*change.payments, extra], updated_at=at(later))
    result = _push(day, device, forged, manager, start=later - 5)
    assert "identity_unverified" in _flags(result), result


def test_a_change_no_manager_allowed_is_stored_and_flagged(day: Day) -> None:
    rig, device, cashier = day.rig, day.centro, day.cashier
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, shifts=(shift,))
    result = _push(day, device, _changed(rig, bill, device, cashier, None, shift.id), cashier)
    assert "permission_missing" in _flags(result), result
    stored = rig.stored(bill.id)
    assert stored is not None and len(stored.payments) == 2


def test_a_reversal_of_a_closed_bill_with_no_new_payment_is_still_held(day: Day) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, shifts=(shift,))
    half = _changed(rig, bill, device, cashier, manager, shift.id, new=False)
    result = _push(day, device, half, cashier)
    assert "sync_conflict" in _flags(result), result


def test_one_change_pushed_again_changes_nothing(day: Day) -> None:
    # a retry, or the second tablet sending back the facts it pulled: added by id, nothing twice
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, shifts=(shift,))
    change = _changed(rig, bill, device, cashier, manager, shift.id)
    first = _push(day, device, change, cashier)
    again = _push(day, device, change, cashier)
    assert _flags(first) == _flags(again) == set()
    stored = rig.stored(bill.id)
    assert stored is not None
    assert sorted(x.id for x in stored.payments) == sorted(x.id for x in change.payments)
    assert _report(day, shift).expected_cash == FLOAT


@pytest.mark.parametrize("a_first", [True, False])
def test_two_devices_changing_one_payment_offline_end_the_same_and_held(
    day: Day, a_first: bool
) -> None:
    # each tablet charged the guest again: both new payments stay, the earliest reversal stands,
    # and the bill is held for a person (paid twice), in either order of arrival
    rig, cashier, manager = day.rig, day.cashier, day.rig.person("manager")
    a, b = day.centro, rig.device(CENTRO)
    shift = _open(day)
    bill = _bill(rig, a, cashier, shift.id)
    _push(day, a, bill, cashier, shifts=(shift,))
    on_a = _changed(rig, bill, a, cashier, manager, shift.id, t=60)
    on_b = _changed(rig, bill, b, cashier, manager, shift.id, t=70)
    pushes = [(a, on_a), (b, on_b)] if a_first else [(b, on_b), (a, on_a)]
    for device, order in pushes:
        _push(day, device, order, cashier)
    stored = rig.stored(bill.id)
    assert stored is not None
    assert len(stored.payments) == 3
    (old,) = [x for x in stored.payments if x.replaces_payment_id is None]
    assert old.reversal is not None and old.reversal.at == at(60)
    assert p.SyncFlag.sync_conflict in stored.flags
