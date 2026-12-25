"""#1475, #1485, #1487 item 3 (contract v0.93.0, proposed, recommended default), in the database.

- A receipt's payments (`CashMovement.covers_payment_ids`) are stored and read back; a list, even
  empty, stays a list, and a receipt from before v0.93.0 stays null.
- A reversal is stored with the device whose push brought it (`PaymentReversal.device_id`).
- A waiter deactivated before her phone synced keeps her cash at the table hers, and a close that
  left cash with a waiter deactivated since is not `unknown_staff` (`pos_push_context` answers
  `former_staff`).
"""

from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at, waiters_collect

from tamal_contracts import pos as p


def _shift(rig: Rig, tablet: UUID, cashier: UUID) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=rig.here, device_id=tablet, business_date=at(0).date(),
        opened_at=at(-30), opened_by=cashier, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip


def _deactivate(rig: Rig, who: UUID) -> None:
    rig.conn.execute("update public.staff set is_active = false where id = %s", (who,))
    rig.conn.commit()


def _movement(rig: Rig, movement_id: UUID) -> p.CashMovement:
    row = rig.conn.execute(
        "select app.pos_cash_movement_document(%s, %s)::text", (rig.tenant, movement_id)
    ).fetchone()
    rig.conn.rollback()
    assert row is not None and row[0] is not None
    return p.CashMovement.model_validate_json(row[0])


def _receipt(shift: p.Shift, who: UUID, by: UUID, covers: list[UUID] | None) -> p.CashMovement:
    return p.CashMovement(
        id=uuid4(), shift_id=shift.id, kind=p.CashMovementKind.cash_in, amount=8400,
        reason_code="waiter_hand_in", from_staff_id=who, covers_payment_ids=covers,
        created_at=at(10), created_by=by, device_id=shift.device_id,
    )  # fmt: skip


@pytest.mark.db
def test_a_receipt_keeps_the_payments_it_covers(rig: Rig) -> None:
    tablet = rig.device()
    cashier, waiter = rig.person("cashier"), rig.person("waiter")
    shift = _shift(rig, tablet, cashier)
    named = _receipt(shift, waiter, cashier, [uuid4(), uuid4()])
    empty = _receipt(shift, waiter, cashier, [])
    old = _receipt(shift, waiter, cashier, None)
    answer = rig.push(tablet, shifts=[shift], cash=[named, empty, old])
    assert all(r.outcome.value == "applied" for r in answer.results), answer.results
    assert _movement(rig, named.id).covers_payment_ids == named.covers_payment_ids
    assert _movement(rig, empty.id).covers_payment_ids == []
    assert _movement(rig, old.id).covers_payment_ids is None


def _cash_sale(rig: Rig, tablet: UUID, shift: p.Shift, who: UUID, **pay: object) -> p.Order:
    check = uuid4()
    payment = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash,
        amount=8400, created_at=at(5), created_by=who, device_id=tablet, **pay,  # type: ignore[arg-type]
    )  # fmt: skip
    lines = [rig.line(tablet, check, who, price=2800, qty="3")]
    return rig.order(tablet, who, lines, check=check, payments=[payment])


@pytest.mark.db
def test_a_reversal_is_stored_with_the_device_that_pushed_it(rig: Rig) -> None:
    tablet, phone = rig.device(), rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    shift = _shift(rig, tablet, cashier)
    back = p.PaymentReversal(
        at=at(8),
        by=manager,
        reason_code="charged_wrong",
        device_id=phone,  # its word
    )
    order = _cash_sale(rig, tablet, shift, cashier, reversal=back)
    rig.push(tablet, shifts=[shift], orders=[order])
    stored = rig.stored(order.id)
    assert stored is not None and stored.payments[0].reversal is not None
    assert stored.payments[0].reversal.device_id == tablet


@pytest.mark.db
def test_a_waiter_deactivated_before_her_phone_synced_keeps_her_cash_hers(rig: Rig) -> None:
    waiters_collect(rig.db_url, rig.here, True)
    try:
        tablet = rig.device()
        cashier, waiter = rig.person("cashier"), rig.person("waiter")
        shift = _shift(rig, tablet, cashier)
        rig.push(tablet, shifts=[shift])
        _deactivate(rig, waiter)
        order = _cash_sale(rig, tablet, shift, waiter, at_table=True)
        answer = rig.push(tablet, orders=[order])
        (result,) = [r for r in answer.results if r.entity.value == "order"]
        assert p.SyncFlag.table_cash_cleared not in result.flags
        stored = rig.stored(order.id)
        assert stored is not None and stored.payments[0].at_table is True
    finally:
        waiters_collect(rig.db_url, rig.here, False)


@pytest.mark.db
def test_a_close_that_left_cash_with_a_waiter_deactivated_since_is_not_unknown_staff(
    rig: Rig,
) -> None:
    tablet = rig.device()
    manager, waiter = rig.person("manager"), rig.person("waiter")
    shift = _shift(rig, tablet, manager)
    close = p.ShiftClose(
        at=at(30), by=manager, counted=[p.DenominationCount(denomination=100000, count=1)],
        counted_cash=100000, expected_cash=100000, difference=0, opening_float=100000,
        hand_ins_left=[p.HandInLeft(staff_id=waiter, amount=13000)],
    )  # fmt: skip
    closed = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(30)}
    )
    rig.push(tablet, shifts=[closed])
    _deactivate(rig, waiter)
    answer = rig.push(tablet, shifts=[closed])
    (result,) = [r for r in answer.results if r.entity.value == "shift"]
    assert p.SyncFlag.unknown_staff not in result.flags
