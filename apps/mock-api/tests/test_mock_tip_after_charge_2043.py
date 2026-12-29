"""TM-2043 (proposed, recommended default "propina-despues") in the mock: a tip the guest adds
after the bill was charged arrives as a tip-only payment (`amount` 0) of the closed bill. The
mock stores it by id with the bill, which stays closed with its other payments as they were,
and the shift's report (the real server's sum, `tamal_pos_core.shift_report`) counts its tip,
never a sale."""

import datetime as dt
from decimal import Decimal
from uuid import uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order, tip_suggestions
from tamal_contracts.sync import PushRequest, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED

CARD = demo.CLOSED_ORDER.payments[1]


def _push(state: PosState, received: dt.datetime, order: p.Order) -> PushResult:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received, orders=as_json([order])
    )
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results
    (result,) = [r for r in results if r.id == order.id]
    return result


def _tip_after(order: p.Order, tip: int, minute: int) -> p.Order:
    pay = CARD.model_copy(
        update={"id": uuid4(), "amount": 0, "tip": tip, "tip_approval": None,
                "created_at": demo.at(16, minute), "device_id": demo.DEVICE}
    )  # fmt: skip
    # the tablet sends its totals worked out again, like any change (contract section 5.3)
    return compute_order(
        order.model_copy(
            update={"payments": [*order.payments, pay], "updated_at": demo.at(16, minute)}
        )
    )


def test_a_tip_after_the_charge_is_stored_and_counted_as_a_tip_only() -> None:
    state = PosState()
    bill = demo.CLOSED_ORDER
    before = state.shift_report(demo.SHIFT)
    (check,) = [c for c in bill.checks if c.id == CARD.check_id]
    (tip,) = tip_suggestions(check.totals.total, [Decimal(10)])  # 10 % of the card's bill

    result = _push(state, demo.at(16, 6), _tip_after(bill, tip, 5))

    assert result.flags == [], result
    stored = state.orders[bill.id][1]
    assert stored.status is p.OrderStatus.closed
    assert stored.payments[: len(bill.payments)] == bill.payments
    assert (stored.totals.paid, stored.totals.due) == (bill.totals.paid, bill.totals.due)
    assert stored.totals.tip == bill.totals.tip + tip
    after = state.shift_report(demo.SHIFT)
    assert after.tips == before.tips + tip
    assert (after.net_sales, after.orders_closed) == (before.net_sales, before.orders_closed)
    assert after.expected_cash == before.expected_cash  # a card tip moves no cash
