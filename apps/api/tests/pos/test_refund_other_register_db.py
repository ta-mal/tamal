"""#1489 (proposed, recommended default), in the database: a waiter's cash at the table refunded
on ANOTHER register.

Centro runs two registers. A waiter's cash at the table is charged into shift A (register 1).
Before "Recibir", register 2's cashier (shift B, open) refunds it from her drawer: the push from
register 2 stamps the reversal with its device, so A's corte keeps the cash hers to hand over and
expects its float, and B's corte expects its float less the refund. The snapshot carries B after
it closed, so a tablet reads the refund the same way.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO
from push_rig import T0, at
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import LEFT, _hand_in, _snapshot, _table_sale, day

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests


def _open_shift(device: UUID, by: UUID, minute: int, float_: int) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=device, business_date=T0.date(),
        opened_at=at(minute), opened_by=by, opening_float=float_,
        status=p.ShiftStatus.open, updated_at=at(minute),
    )  # fmt: skip


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


def _refunded_on_register_2(day: Day) -> tuple[p.Shift, p.Shift, UUID, UUID]:
    """A on register 1 with the waiter's cash at the table, B on register 2, and register 2's
    cashier's refund of that cash, pushed from register 2. (A, B, register 2, the waiter.)"""
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day.centro, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    register_2 = day.rig.device(CENTRO)
    b = _open_shift(register_2, day.cashier, 100, 50000)
    answer = day.rig.push(register_2, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    back = p.PaymentReversal(
        at=at(130), by=day.cashier, authorized_by=manager, reason_code="charged_wrong"
    )
    pay = sale.payments[0].model_copy(update={"reversal": back})
    refunded = edited(sale, payments=[pay], updated_at=at(130))
    answer = day.rig.push(register_2, orders=[refunded], sent=SENT)
    (result,) = [r for r in answer.results if r.id == sale.id]
    assert result.outcome.value in {"applied", "merged"}, result
    stored = day.rig.stored(sale.id)
    assert stored is not None and stored.payments[0].reversal is not None
    assert stored.payments[0].reversal.device_id == register_2
    return a, b, register_2, waiter


@pytest.mark.db
def test_a_refund_on_another_register_comes_out_of_that_drawer(day: Day) -> None:
    a, b, _, waiter = _refunded_on_register_2(day)
    # A: the waiter still has the cash to hand over; A's drawer never held it
    assert _hand_in(day, a, waiter).pending == LEFT
    assert _report(day, a).expected_cash == a.opening_float
    # B: its drawer paid the refund, and B has no hand-in of hers
    in_b = _report(day, b)
    assert in_b.expected_cash == b.opening_float - LEFT
    assert [h for h in in_b.hand_ins if h.staff_id == waiter] == []


@pytest.mark.db
def test_the_snapshot_carries_the_closed_shift_that_paid_the_refund(day: Day) -> None:
    a, b, register_2, _ = _refunded_on_register_2(day)
    close = p.ShiftClose(
        at=at(160), by=day.cashier, counted_cash=50000 - LEFT, expected_cash=50000 - LEFT,
        difference=0, opening_float=b.opening_float,
    )  # fmt: skip
    done = b.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(160)}
    )
    answer = day.rig.push(register_2, shifts=[done], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    assert _report(day, b).expected_cash == b.opening_float - LEFT
    assert b.id in {s.id for s in _snapshot(day).payment_shifts}
    assert a.id in {s.id for s in _snapshot(day).open_shifts}


def _closed(b: p.Shift, by: UUID, minute: int) -> p.Shift:
    close = p.ShiftClose(
        at=at(minute), by=by, counted_cash=b.opening_float, expected_cash=b.opening_float,
        difference=0, opening_float=b.opening_float,
    )  # fmt: skip
    return b.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(minute)}
    )


@pytest.mark.db
def test_a_reversal_stored_after_the_close_is_listed_after_it(day: Day) -> None:
    # #1560: register 2 closes B at 160 with its float counted; later it pushes a reversal of the
    # waiter's cash dated at 130 by its own clock, inside B (as an offline register does: cash
    # before orders). B still paid it, so its corte expects its float less the refund, and lists
    # the refund after the close; the waiter still has the cash in A
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day.centro, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    register_2 = day.rig.device(CENTRO)
    b = _open_shift(register_2, day.cashier, 100, 50000)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(register_2, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(register_2, shifts=[_closed(b, day.cashier, 160)], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    back = p.PaymentReversal(
        at=at(130), by=day.cashier, authorized_by=manager, reason_code="charged_wrong"
    )
    pay = sale.payments[0].model_copy(update={"reversal": back})
    answer = day.rig.push(
        register_2, orders=[edited(sale, payments=[pay], updated_at=at(130))], sent=SENT
    )
    assert all(r.code is None for r in answer.results), answer
    in_b = _report(day, b)
    assert in_b.expected_cash == b.opening_float - LEFT
    rows = [(r.kind, r.payment_id, r.amount) for r in in_b.after_close]
    assert rows == [(p.AfterCloseKind.refunded, pay.id, pay.amount)]
    assert _hand_in(day, a, waiter).pending == LEFT


@pytest.mark.db
def test_an_earlier_reversal_from_another_register_keeps_the_stored_device(day: Day) -> None:
    # #1560: register 1 reversed the waiter's cash at 130 (stored, register 1's: A's drawer
    # paid it, #1485). Register 2 then pushes its own reversal dated at 120: the earlier one
    # stands, but it stays register 1's, so B never pays it, and the order is flagged
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day.centro, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    register_2 = day.rig.device(CENTRO)
    b = _open_shift(register_2, day.cashier, 100, 50000)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(register_2, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer

    def reversed_at(minute: int) -> p.Order:
        back = p.PaymentReversal(
            at=at(minute), by=day.cashier, authorized_by=manager, reason_code="charged_wrong"
        )
        pay = sale.payments[0].model_copy(update={"reversal": back})
        return edited(sale, payments=[pay], updated_at=at(minute))

    answer = day.rig.push(day.centro, orders=[reversed_at(130)], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(register_2, orders=[reversed_at(120)], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    stored = day.rig.stored(sale.id)
    assert stored is not None
    kept = stored.payments[0].reversal
    assert kept is not None and (kept.at, kept.device_id) == (at(120), day.centro)
    assert p.SyncFlag.totals_mismatch in stored.flags
    assert _report(day, b).expected_cash == b.opening_float


@pytest.mark.db
def test_a_replaced_reversal_after_the_close_stays_that_drawers_and_is_listed(day: Day) -> None:
    # #1560: register 2 paid the refund at 130 while B was open, and B closed at 160 with it
    # counted. Register 1 then pushes its own reversal dated at 120: it replaces the content
    # (earliest wins) and the database takes it as a new receipt, but the refund stays register
    # 2's, so B still paid it (its count stands) and lists it after the close; flagged
    waiter, manager = day.rig.person("waiter"), day.rig.person("manager")
    a = _open_shift(day.centro, manager, -50, 100000)
    sale = _table_sale(day.rig, day.centro, waiter, a.id)
    register_2 = day.rig.device(CENTRO)
    b = _open_shift(register_2, day.cashier, 100, 50000)
    answer = day.rig.push(day.centro, orders=[sale], shifts=[a], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(register_2, shifts=[b], sent=SENT)
    assert all(r.code is None for r in answer.results), answer

    def reversed_at(minute: int) -> p.Order:
        back = p.PaymentReversal(
            at=at(minute), by=day.cashier, authorized_by=manager, reason_code="charged_wrong"
        )
        return edited(
            sale,
            payments=[sale.payments[0].model_copy(update={"reversal": back})],
            updated_at=at(minute),
        )

    answer = day.rig.push(register_2, orders=[reversed_at(130)], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = day.rig.push(register_2, shifts=[_closed(b, day.cashier, 160)], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    assert _report(day, b).after_close == []
    answer = day.rig.push(day.centro, orders=[reversed_at(120)], sent=SENT)
    pay = sale.payments[0]
    assert all(r.code is None for r in answer.results), answer
    stored = day.rig.stored(sale.id)
    assert stored is not None and p.SyncFlag.totals_mismatch in stored.flags
    kept = stored.payments[0].reversal
    assert kept is not None and (kept.at, kept.device_id) == (at(120), register_2)
    in_b = _report(day, b)
    assert in_b.expected_cash == b.opening_float - LEFT
    assert [(r.kind, r.payment_id) for r in in_b.after_close] == [
        (p.AfterCloseKind.refunded, pay.id)
    ]
