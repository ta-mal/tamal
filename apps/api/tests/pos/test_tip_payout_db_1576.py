"""TM-1576 (contract v0.118.0, proposed, recommended default "propina-tuya"), in the database.

- A waiter keeps her cash tips: her hand-in (`HandIn.pending`) is the cash for her sales alone.
- The cashier's "Recibir" receives that cash and pays her card tips from the drawer: a
  `tip_payout` naming her and the card payment, stored with no flag; the drawer's expected cash
  takes the payout off.
- A second payout of the same tip is stored and flagged `duplicate_hand_in`, never refused, and
  its cash still left the drawer.
- The snapshot sends the payout of a tip of an order it sends, after the drawer that paid it
  closed, so a tablet does not show those tips owed again.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import CENTRO
from push_rig import T0, Rig, at
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import _hand_in, _snapshot, day

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests

SALE, CASH_TIP = 13700, 1000
CARD_HALF, CARD_TIP = 10000, 1000
FLOAT = 50000


def _open(day: Day) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=CENTRO, device_id=day.centro, business_date=T0.date(),
        opened_at=at(-50), opened_by=day.cashier, opening_float=FLOAT,
        status=p.ShiftStatus.open, updated_at=at(-50),
    )  # fmt: skip


def _cash_sale(rig: Rig, device: UUID, waiter: UUID, shift: UUID) -> p.Order:
    """Her table, paid in cash in her hand with a tip: closed."""
    check = uuid4()
    order = rig.order(device, waiter, [rig.line(device, check, waiter, price=SALE, t=60)],
                      check=check, t=60)  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.cash, amount=SALE,
        tip=CASH_TIP, created_at=at(80), created_by=waiter, device_id=device, at_table=True,
    )  # fmt: skip
    return edited(order, payments=[pay], status=p.OrderStatus.closed, closed_at=at(81),
                  updated_at=at(81))  # fmt: skip


def _card_half(rig: Rig, device: UUID, waiter: UUID, shift: UUID) -> p.Order:
    """Her other table, half paid by card with a tip: still open."""
    check = uuid4()
    order = rig.order(device, waiter, [rig.line(device, check, waiter, price=2 * CARD_HALF, t=62)],
                      check=check, t=62)  # fmt: skip
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift, method=p.PaymentMethod.card,
        amount=CARD_HALF, tip=CARD_TIP, created_at=at(85), created_by=waiter, device_id=device,
    )  # fmt: skip
    return edited(order, payments=[pay], updated_at=at(85))


def _movement(
    shift: p.Shift, kind: p.CashMovementKind, amount: int, waiter: UUID, by: UUID,
    pay: UUID, minute: int,
) -> p.CashMovement:  # fmt: skip
    return p.CashMovement(
        id=uuid4(), shift_id=shift.id, kind=kind, amount=amount,
        reason_code="waiter_hand_in" if kind is p.CashMovementKind.cash_in else "waiter_card_tips",
        from_staff_id=waiter, covers_payment_ids=[pay], created_at=at(minute), created_by=by,
        device_id=shift.device_id,
    )  # fmt: skip


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.device_get(day.centro, f"/v1/pos/shifts/{shift.id}/report")
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


@pytest.mark.db
def test_recibir_takes_her_sale_cash_and_pays_her_card_tips_from_the_drawer(day: Day) -> None:
    rig, waiter = day.rig, day.rig.person("waiter")
    shift = _open(day)
    cash, card = (
        _cash_sale(rig, day.centro, waiter, shift.id),
        _card_half(rig, day.centro, waiter, shift.id),
    )
    answer = rig.push(day.centro, orders=[cash, card], shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer

    # she keeps her cash tip: her hand-in is the sale's cash alone
    assert _hand_in(day, shift, waiter).pending == SALE
    assert _report(day, shift).expected_cash == FLOAT

    receipt = _movement(shift, p.CashMovementKind.cash_in, SALE, waiter, day.cashier,
                        cash.payments[0].id, 100)  # fmt: skip
    payout = _movement(shift, p.CashMovementKind.tip_payout, CARD_TIP, waiter, day.cashier,
                       card.payments[0].id, 100)  # fmt: skip
    sessions = [rig.session(day.centro, day.cashier, at(95))]
    answer = rig.push(day.centro, cash=[receipt, payout], sessions=sessions, sent=SENT)
    by_id = {r.id: r for r in answer.results}
    for m in (receipt, payout):
        assert by_id[m.id].outcome.value == "applied", by_id[m.id]
        assert by_id[m.id].flags == [], by_id[m.id]
    assert _hand_in(day, shift, waiter).pending == 0
    assert _report(day, shift).expected_cash == FLOAT + SALE - CARD_TIP

    # a second payout of the same tip: stored and flagged, and its cash still left the drawer
    again = _movement(shift, p.CashMovementKind.tip_payout, CARD_TIP, waiter, day.cashier,
                      card.payments[0].id, 110)  # fmt: skip
    answer = rig.push(day.centro, cash=[again], sessions=sessions, sent=SENT)
    (result,) = [r for r in answer.results if r.id == again.id]
    assert result.outcome.value == "applied", result
    assert result.flags == ["duplicate_hand_in"], result
    assert _report(day, shift).expected_cash == FLOAT + SALE - 2 * CARD_TIP

    # the drawer closes; her other table is still open, so the snapshot sends it, and with it
    # both payouts of its tip (a tablet reads the earliest as the one that paid it)
    close = p.ShiftClose(
        at=at(120), by=day.cashier, counted=[], counted_cash=0,
        expected_cash=FLOAT + SALE - 2 * CARD_TIP, difference=-(FLOAT + SALE - 2 * CARD_TIP),
        opening_float=FLOAT,
    )  # fmt: skip
    closed = shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(120)}
    )
    answer = rig.push(day.centro, shifts=[closed], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    snap = _snapshot(day)
    assert card.id in {o.id for o in snap.open_orders}
    assert shift.id not in {s.id for s in snap.open_shifts}
    paid = {m.id for m in snap.cash_movements if m.kind is p.CashMovementKind.tip_payout}
    assert paid == {payout.id, again.id}
    assert receipt.id not in {m.id for m in snap.cash_movements}
