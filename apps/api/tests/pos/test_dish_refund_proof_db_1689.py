"""#1689 (proposed, contract v0.165.0): the server's checks of a dish refund, in the database.

Through the real push and the real corte:
- a manager's proof made for one refund (a smaller amount, another dish) does not check for
  another: stored, the event `unproven`, the order `identity_unverified`, the corte row
  `unverified`; never refused, and the money still leaves the drawer;
- a refund nobody with `pos.void` allowed is marked and its corte row `unverified` too;
- a refund paid from a shift the server does not hold, or from another location's, is
  `sync_conflict`; one paid from a shift pushed with it is not.
Fixed clocks (`push_rig.at`).
"""

from decimal import Decimal as D
from typing import Any
from uuid import uuid4

import pytest
from push_rig import at
from sales_rig import edited
from shift_rig import Day
from test_closed_shift_cash_db import day
from test_dish_refund_db_1679 import _bill, _flags, _push, _refund, _report
from test_tip_payout_db_1576 import _open

from tamal_contracts import pos as p

__all__ = ["day"]  # the fixture, shared with the #1487 tests
pytestmark = pytest.mark.db


def _kept(day: Day, order_id: Any) -> p.OrderEvent:
    stored = day.rig.stored(order_id)
    assert stored is not None
    (refund,) = [e for e in stored.events if e.kind is p.OrderEventKind.dish_refunded]
    return refund


@pytest.mark.parametrize("signed", ["amount", "dish"])
def test_a_proof_made_for_another_refund_is_flagged_and_not_trusted(day: Day, signed: str) -> None:
    """A manager typed the PIN for one Coke ($30); the tablet sent both ($60), or the
    quesadilla, with that proof: stored, marked, flagged, the corte row unverified."""
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    coke = sorted(bill.lines, key=lambda x: x.price)[0].id
    swaps: dict[str, dict[str, Any]] = {
        "amount": {"amount": 3000},
        "dish": {"items": [(coke, D(1))], "amount": 4800},
    }
    swap = swaps[signed]
    # amount: both Cokes ($60) on the cash payment; dish: one quesadilla ($48) on it
    items = [(0, "2")] if signed == "amount" else [(1, "1")]
    refund = _refund(rig, bill, device, shift.id, cashier, manager, items, pay=1, signed=swap)

    result = _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager)

    assert "identity_unverified" in _flags(result), result
    assert "permission_missing" not in _flags(result)
    assert _kept(day, bill.id).unproven
    (row,) = _report(day, shift).dish_refund_items
    assert (row.unverified, row.over) == (True, False)
    assert row.amount == (6000 if signed == "amount" else 4800)  # it was given back


@pytest.mark.parametrize("who", ["cashier", "nobody"])
def test_a_refund_no_manager_allowed_is_marked_on_the_corte(day: Day, who: str) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    before = _report(day, shift).expected_cash
    allowed_by = cashier if who == "cashier" else None
    refund = _refund(rig, bill, device, shift.id, cashier, allowed_by, [(0, "1")], pay=1)

    result = _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager)

    assert "permission_missing" in _flags(result), result
    assert _kept(day, bill.id).unproven
    report = _report(day, shift)
    (row,) = report.dish_refund_items
    assert row.unverified and row.method is p.PaymentMethod.cash
    assert report.expected_cash == before - 3000  # the money left the drawer all the same


def test_the_honest_refund_s_corte_row_is_not_marked(day: Day) -> None:
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    refund = _refund(rig, bill, device, shift.id, cashier, manager, [(0, "1")], pay=1)
    result = _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager)
    assert _flags(result) & {"sync_conflict", "identity_unverified", "permission_missing"} == set()
    (row,) = _report(day, shift).dish_refund_items
    assert not row.unverified


@pytest.mark.parametrize("drawer", ["unknown", "other_location"])
def test_a_refund_paid_from_a_shift_the_location_does_not_hold_is_flagged(
    day: Day, drawer: str
) -> None:
    """Item 3: a `shift_id` the server does not hold, or Polanco's on a Centro bill: the refund
    pays from no drawer of Centro and no corte of Centro lists it: `sync_conflict`."""
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    shift = _open(day)
    bill = _bill(rig, device, cashier, shift.id)
    _push(day, device, bill, cashier, manager, shifts=(shift,))
    named = uuid4() if drawer == "unknown" else day.polanco_shift.id
    refund = _refund(rig, bill, device, named, cashier, manager, [(0, "1")], pay=1)

    result = _push(day, device, edited(bill, events=[refund], updated_at=at(60)), cashier, manager)

    assert "sync_conflict" in _flags(result), result
    assert "identity_unverified" not in _flags(result)  # proven: only the drawer is wrong
    stored = rig.stored(bill.id)
    assert stored is not None and p.SyncFlag.sync_conflict in stored.flags
    assert any(e.id == refund.id for e in stored.events)  # stored, never refused
    assert _report(day, shift).dish_refund_items == []


def test_a_refund_paid_from_a_shift_pushed_with_it_is_not_flagged(day: Day) -> None:
    """An offline register pushes its new shift and the refund it paid together."""
    rig, device, cashier, manager = day.rig, day.centro, day.cashier, day.rig.person("manager")
    paid_in = _open(day)
    bill = _bill(rig, device, cashier, paid_in.id)
    _push(day, device, bill, cashier, manager, shifts=(paid_in,))
    bar = rig.device()
    fresh = p.Shift(
        id=uuid4(), location_id=rig.here, device_id=bar, business_date=paid_in.business_date,
        opened_at=at(-40), opened_by=cashier, opening_float=0, status=p.ShiftStatus.open,
        updated_at=at(-40),
    )  # fmt: skip
    refund = _refund(rig, bill, bar, fresh.id, cashier, manager, [(0, "1")], pay=1)

    result = _push(day, bar, edited(bill, events=[refund], updated_at=at(60)), cashier, manager,
                   shifts=(fresh,), start=-45)  # fmt: skip

    assert _flags(result) & {"sync_conflict", "identity_unverified", "permission_missing"} == set()
    # a later push of the bill from the first register still finds that shift on the server
    again = _push(day, device, edited(bill, events=[refund], updated_at=at(70)), cashier, manager)
    assert "sync_conflict" not in _flags(again)
