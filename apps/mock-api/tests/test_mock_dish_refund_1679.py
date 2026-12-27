"""#1679 (proposed, recommended default "devolver-platillo") in the mock: a `dish_refunded` event
pushed on a closed bill is stored with the bill, which stays closed with its payments as they
were, and the shift's report (the real server's sum, `tamal_pos_core.shift_report`) lists it and
takes a cash one out of the expected cash. One that gives back more than the dishes allow is
stored, flagged `sync_conflict` and listed `over`."""

import datetime as dt
from decimal import Decimal
from uuid import uuid4

from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED
from tamal_pos_core.dish_refund import refund_amount

CASH = demo.CLOSED_ORDER.payments[0]  # $333.34 in cash with a $50 tip
CARD = demo.CLOSED_ORDER.payments[1]


def _push(state: PosState, received: dt.datetime, order: p.Order) -> PushResult:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received, orders=as_json([order])
    )
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results
    (result,) = [r for r in results if r.id == order.id]
    return result


def _refund(
    order: p.Order, pay: p.Payment, qty: str, minute: int, *, amount: int | None = None
) -> p.OrderEvent:
    line = order.lines[0]
    asked = [(line.id, Decimal(qty))]
    worth = refund_amount(order, asked)
    assert worth is not None
    data = p.DishRefundData(
        payment_id=pay.id, shift_id=demo.SHIFT,
        items=[p.RefundItem(line_id=line.id, qty=Decimal(qty))],
        amount=worth if amount is None else amount, cycle=order.reopen_count,
    )  # fmt: skip
    return p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.dish_refunded, at=demo.at(16, minute), by=demo.BETO,
        authorized_by=demo.BETO, device_id=demo.DEVICE, reason_code="no_llego",
        data=data.model_dump(mode="json"),
    )  # fmt: skip


def _with(order: p.Order, minute: int, *events: p.OrderEvent) -> p.Order:
    return order.model_copy(
        update={"events": [*order.events, *events], "updated_at": demo.at(16, minute)}
    )


def test_a_refund_is_stored_and_the_shift_report_lists_it() -> None:
    state = PosState()
    bill = demo.CLOSED_ORDER
    before = state.shift_report(demo.SHIFT)
    assert (before.dish_refunds, before.dish_refund_items) == (0, [])

    cash, card = _refund(bill, CASH, "1", 5), _refund(bill, CARD, "1", 6)
    result = _push(state, demo.at(16, 7), _with(bill, 6, cash, card))

    assert p.SyncFlag.sync_conflict not in result.flags, result
    stored = state.orders[bill.id][1]
    assert stored.status is p.OrderStatus.closed and stored.payments == bill.payments
    assert {e.id for e in stored.events if e.kind is p.OrderEventKind.dish_refunded} == {
        cash.id, card.id,
    }  # fmt: skip
    after = state.shift_report(demo.SHIFT)
    worth = refund_amount(bill, [(bill.lines[0].id, Decimal(1))])
    assert worth == 7650
    assert after.dish_refunds == 2 * worth
    assert [(r.method, r.amount, r.over) for r in after.dish_refund_items] == [
        (p.PaymentMethod.cash, worth, False), (p.PaymentMethod.card, worth, False),
    ]  # fmt: skip
    assert after.expected_cash == before.expected_cash - worth  # only the cash one left the drawer


def test_a_refund_of_more_than_the_dishes_allow_is_stored_flagged_and_listed_over() -> None:
    state = PosState()
    bill = demo.CLOSED_ORDER
    wrong = _refund(bill, CASH, "1", 5, amount=9999)

    result = _push(state, demo.at(16, 6), _with(bill, 5, wrong))

    assert p.SyncFlag.sync_conflict in result.flags, result
    (row,) = state.shift_report(demo.SHIFT).dish_refund_items
    assert (row.event_id, row.amount, row.over) == (wrong.id, 9999, True)
