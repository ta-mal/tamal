"""#1679 (contract v0.151.0, proposed, recommended default "devolver-platillo"), in the database.

"Devolver un platillo" on a closed bill is a `dish_refunded` event pushed like any other fact:

- with a manager's PIN proof it is stored with no flag, and the drawer's corte lists it (a cash
  one also leaves the expected cash; a card one does not);
- a proof made for another cycle is `identity_unverified` (the event `unproven`), an authorizer
  without `pos.void` or none at all is `permission_missing`; all are stored, never refused;
- one that gives back more than is left on its payment is stored, `sync_conflict`, listed `over`;
- one pushed into the register's next open shift for a bill of the day before, paid in a closed
  drawer, is listed in the next drawer's corte and not in the old one's;
- two devices pushing their refunds end the same in either order.
Fixed clocks (`push_rig.at`); the migration is 20261227020000.
"""

from collections.abc import Mapping
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import T0, Rig, at, verifier_key
from sales_rig import edited
from shift_rig import SENT, Day
from test_closed_shift_cash_db import day
from test_tip_payout_db_1576 import FLOAT, _open

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult
from tamal_pos_core.dish_refund import refund_amount

__all__ = ["day"]  # the fixture, shared with the #1487 tests
pytestmark = pytest.mark.db

CARD_TIP = 750
CARD, CASH = 7500, 8100


def _bill(rig: Rig, device: UUID, by: UUID, shift: UUID, t0: float = 0, **header: Any) -> p.Order:
    """2 Cokes at $30 and 2 quesadillas at $48 ($156): $75 on a card with a $7.50 tip and $81 in
    cash, closed. `_refund`'s line 0 is the Coke, 1 the quesadilla."""
    check = uuid4()
    lines = [
        rig.line(device, check, by, price=3000, qty="2", t=t0),
        rig.line(device, check, by, price=4800, qty="2", t=t0),
    ]
    order = rig.order(device, by, lines, check=check, t=t0, **header)
    assert order.totals.total == CARD + CASH, order.totals
    pays = [
        p.Payment(
            id=uuid4(), check_id=check, shift_id=shift, method=method, amount=amount, tip=tip,
            created_at=at(t0 + 20), created_by=by, device_id=device,
        )
        for method, amount, tip in (
            (p.PaymentMethod.card, CARD, CARD_TIP),
            (p.PaymentMethod.cash, CASH, 0),
        )
    ]  # fmt: skip
    return edited(
        order, payments=pays, status=p.OrderStatus.closed, closed_at=at(t0 + 22),
        updated_at=at(t0 + 22),
    )  # fmt: skip


def _refund(
    rig: Rig,
    bill: p.Order,
    device: UUID,
    shift: UUID,
    by: UUID,
    manager: UUID | None,
    items: list[tuple[int, str]],
    *,
    pay: int,
    tip: int = 0,
    t: float = 60,
    proof_cycle: int = 0,
    signed: Mapping[str, Any] | None = None,
) -> p.OrderEvent:
    """A refund of `items` (line index, qty) on payment `pay`, the manager's PIN typed at `t`;
    the proof (#1689: it signs the refund's money and dishes) signs `proof_cycle` (the bill's is
    0), and `signed` swaps any other part it signs (`amount`, `items`, ...) for another value."""
    by_price = sorted(bill.lines, key=lambda x: x.price)  # a stored bill's lines come in id order
    asked = [(by_price[i].id, D(qty)) for i, qty in items]
    amount = refund_amount(bill, asked)
    assert amount is not None
    data = p.DishRefundData(
        payment_id=bill.payments[pay].id, shift_id=shift, amount=amount, tip=tip,
        items=[p.RefundItem(line_id=line, qty=qty) for line, qty in asked], cycle=0,
    ).model_dump(mode="json")  # fmt: skip
    event_id = uuid4()
    proof = None
    if manager is not None:
        key = pin.proof_key(verifier_key(rig.salts[device]), rig.pin_keys[manager])
        parts: dict[str, Any] = {
            "order_id": bill.id, "cycle": proof_cycle, "payment_id": bill.payments[pay].id,
            "shift_id": shift, "items": asked, "amount": amount, "tip": tip,
            "reason_code": "no_llego",
        } | dict(signed or {})  # fmt: skip
        message = pin.dish_refund_authorization_message(manager, device, event_id, at(t), **parts)
        proof = pin.prove(key, message)
    return p.OrderEvent(
        id=event_id, kind=p.OrderEventKind.dish_refunded, at=at(t), by=by, authorized_by=manager,
        authorization_proof=proof, device_id=device, reason_code="no_llego", data=data,
    )  # fmt: skip


def _push(
    day: Day, device: UUID, order: p.Order, *who: UUID, shifts: tuple[p.Shift, ...] = (),
    start: float = -5, sent: Any = SENT,
) -> PushResult:  # fmt: skip
    """One push of `order` from `device` behind the PIN sessions of `who`: stored, never refused."""
    rig = day.rig
    sessions = [rig.session(device, w, at(start)) for w in who]
    answer = rig.push(device, orders=[order], shifts=shifts, sessions=sessions, sent=sent)
    (result,) = [r for r in answer.results if r.id == order.id]
    assert isinstance(result, PushResult) and result.code is None, result
    assert result.outcome.value in {"applied", "merged"}, result
    return result


def _report(day: Day, shift: p.Shift) -> p.ShiftReport:
    seen = day.report_get(day.centro, shift.id)
    assert seen.status_code == 200, seen.text
    return p.ShiftReport.model_validate(seen.json())


def _flags(result: PushResult) -> set[str]:
    return {f.value for f in result.flags}


def test_a_refund_with_the_managers_pin_is_stored_clean_and_the_corte_lists_it(day: Day) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    before = _report(day, shift)
    assert (before.dish_refunds, before.dish_refund_items) == (0, [])
    assert before.expected_cash == FLOAT + CASH

    on_card = _refund(
        rig, bill, device, shift.id, cashier, manager, [(1, "1")], pay=0, tip=CARD_TIP
    )
    in_cash = _refund(rig, bill, device, shift.id, cashier, manager, [(0, "1")], pay=1, t=65)
    result = _push(day, device, edited(bill, events=[on_card, in_cash], updated_at=at(65)),
                   cashier, manager)  # fmt: skip
    assert _flags(result) & {"sync_conflict", "permission_missing", "identity_unverified"} == set()
    stored = rig.stored(bill.id)
    assert stored is not None and stored.status is p.OrderStatus.closed
    # the payments are never rewritten (stored in id order)
    assert sorted(stored.payments, key=lambda x: x.id) == sorted(bill.payments, key=lambda x: x.id)
    kept = {e.id: e for e in stored.events if e.kind is p.OrderEventKind.dish_refunded}
    assert set(kept) == {on_card.id, in_cash.id} and not any(e.unproven for e in kept.values())

    after = _report(day, shift)
    assert (after.dish_refunds, after.dish_refund_tips) == (4800 + 3000, CARD_TIP)
    rows = after.dish_refund_items
    assert [(r.method, r.amount, r.tip, r.authorized_by, r.over) for r in rows] == [
        (p.PaymentMethod.card, 4800, CARD_TIP, manager, False),
        (p.PaymentMethod.cash, 3000, 0, manager, False),
    ]  # fmt: skip
    assert after.expected_cash == before.expected_cash - 3000  # only the cash one left the drawer


def test_the_corte_names_the_manager_who_allowed_a_refund(day: Day) -> None:
    """`DishRefund.authorized_by` is "named in `staff_names`" (the contract)."""
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    refund = _refund(rig, bill, device, shift.id, cashier, manager, [(0, "1")], pay=1)
    _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager)
    assert manager in _report(day, shift).staff_names


@pytest.mark.parametrize("case", ["other_cycle", "cashier_authorizes", "nobody_authorizes"])
def test_a_refund_without_a_proven_manager_is_stored_and_flagged(day: Day, case: str) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    who = {"other_cycle": manager, "cashier_authorizes": cashier, "nobody_authorizes": None}[case]
    refund = _refund(rig, bill, device, shift.id, cashier, who, [(0, "1")], pay=1,
                     proof_cycle=3 if case == "other_cycle" else 0)  # fmt: skip

    result = _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager)

    flag = "identity_unverified" if case == "other_cycle" else "permission_missing"
    assert flag in _flags(result), result
    if case == "other_cycle":  # a proof of another cycle, not a missing permission
        assert "permission_missing" not in _flags(result)
    stored = rig.stored(bill.id)
    assert stored is not None
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.dish_refunded]
    # #1689: marked in every case (a cashier or nobody allowed it, or the proof did not check)
    assert kept.id == refund.id and kept.unproven
    (row,) = _report(day, shift).dish_refund_items
    assert (row.amount, row.unverified) == (3000, True)  # it was given back; a manager checks it


def test_a_refund_of_more_than_is_left_on_its_payment_is_stored_and_listed_over(day: Day) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    # every dish ($156) back on the card payment, which holds $82.50 with its tip
    refund = _refund(rig, bill, device, shift.id, cashier, manager, [(0, "2"), (1, "2")], pay=0)

    result = _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager)

    assert "sync_conflict" in _flags(result), result
    stored = rig.stored(bill.id)
    assert stored is not None and p.SyncFlag.sync_conflict in stored.flags
    assert any(e.id == refund.id for e in stored.events)
    (row,) = _report(day, shift).dish_refund_items
    assert (row.method, row.amount, row.over) == (p.PaymentMethod.card, CARD + CASH, True)


def test_a_refund_in_the_next_shift_for_a_bill_of_the_day_before_is_listed_there(day: Day) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    old = p.Shift(
        id=uuid4(), location_id=rig.here, device_id=device, business_date=at(-960).date(),
        opened_at=at(-1000), opened_by=cashier, opening_float=FLOAT, status=p.ShiftStatus.closed,
        close=p.ShiftClose(at=at(-840), by=cashier, counted_cash=FLOAT + CASH,
                           expected_cash=FLOAT + CASH, difference=0),
        updated_at=at(-840),
    )  # fmt: skip
    assert old.business_date < T0.date()
    bill = _bill(rig, device, cashier, old.id, -930, opened_at=at(-930),
                 business_date=old.business_date)  # fmt: skip
    _push(day, device, bill, cashier, manager, shifts=(old,), start=-960, sent=at(-800))
    new = _open(day)
    refund = _refund(rig, bill, device, new.id, cashier, manager, [(0, "1")], pay=1)

    result = _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager,
                   shifts=(new,))  # fmt: skip

    assert _flags(result) & {"sync_conflict", "permission_missing", "identity_unverified"} == set()
    here, there = _report(day, new), _report(day, old)
    assert [(r.order_id, r.amount) for r in here.dish_refund_items] == [(bill.id, 3000)]
    assert here.expected_cash == FLOAT - 3000  # the new drawer paid it
    assert (there.dish_refunds, there.dish_refund_items) == (0, [])  # the old one did not


def _closed(rig: Rig, device: UUID, by: UUID) -> p.Shift:
    """A shift of the day before on `device`, closed with its float."""
    return p.Shift(
        id=uuid4(), location_id=rig.here, device_id=device, business_date=at(-960).date(),
        opened_at=at(-1000), opened_by=by, opening_float=FLOAT, status=p.ShiftStatus.closed,
        close=p.ShiftClose(at=at(-840), by=by, counted_cash=FLOAT, expected_cash=FLOAT,
                           difference=0),
        updated_at=at(-840),
    )  # fmt: skip


def test_a_refund_naming_a_closed_shift_of_the_register_is_paid_by_its_next_drawer(
    day: Day,
) -> None:
    """Skeptic review round 1: the register's tablet still names yesterday's shift, closed, for
    a bill paid on another register; the register's open drawer paid it and both cortes agree."""
    rig, here, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    bar = rig.device()
    paid_at_bar = _closed(rig, bar, cashier)
    stale = _closed(rig, here, cashier)
    bill = _bill(rig, bar, cashier, paid_at_bar.id, -930, opened_at=at(-930),
                 business_date=paid_at_bar.business_date)  # fmt: skip
    _push(day, bar, bill, cashier, manager, shifts=(paid_at_bar,), start=-960, sent=at(-800))
    new = _open(day)
    refund = _refund(rig, bill, here, stale.id, cashier, manager, [(0, "1")], pay=1)

    result = _push(day, here, edited(bill, events=[refund], updated_at=at(60)), cashier, manager,
                   shifts=(stale, new))  # fmt: skip

    assert _flags(result) & {"sync_conflict", "permission_missing", "identity_unverified"} == set()
    now, then = _report(day, new), _report(day, stale)
    assert [(r.order_id, r.amount) for r in now.dish_refund_items] == [(bill.id, 3000)]
    assert now.expected_cash == FLOAT - 3000  # the open drawer paid it
    assert (then.dish_refunds, then.dish_refund_items) == (0, [])  # yesterday's did not


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_devices_pushing_their_refunds_end_the_same_in_either_order(
    day: Day, first: str
) -> None:
    rig, a, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    b = rig.device()
    shift = _open(day)
    bill = _bill(rig, a, cashier, shift.id)
    _push(day, a, bill, cashier, manager, shifts=(shift,))
    before = _report(day, shift).expected_cash
    # A gives back both Cokes on the card; B, not knowing, one of them in cash: it goes over
    both = _refund(rig, bill, a, shift.id, cashier, manager, [(0, "2")], pay=0, t=60)
    again = _refund(rig, bill, b, shift.id, cashier, manager, [(0, "1")], pay=1, t=65)
    from_a = (a, edited(bill, events=[both], updated_at=at(60)))
    from_b = (b, edited(bill, events=[again], updated_at=at(65)))

    for device, doc in (from_a, from_b) if first == "a" else (from_b, from_a):
        _push(day, device, doc, cashier, manager)

    stored = rig.stored(bill.id)
    assert stored is not None
    assert {e.id for e in stored.events if e.kind is p.OrderEventKind.dish_refunded} == {
        both.id, again.id,
    }  # fmt: skip
    assert p.SyncFlag.sync_conflict in stored.flags
    assert not {p.SyncFlag.permission_missing, p.SyncFlag.identity_unverified} & set(stored.flags)
    report = _report(day, shift)
    assert [(r.event_id, r.method, r.amount, r.over) for r in report.dish_refund_items] == [
        (both.id, p.PaymentMethod.card, 6000, False),
        (again.id, p.PaymentMethod.cash, 3000, True),
    ]  # fmt: skip
    assert report.expected_cash == before - 3000
