"""#2170 (proposed, recommended default, waiter loop r134) in the mock: a dish held "En espera"
that a tablet sends after the bill closed (an older app's close), or that stays unsent on a closed
bill, is stored as pushed and flagged `held_on_closed_bill`, never refused; one sent before the
close ("Enviar y cobrar") is not."""

from decimal import Decimal as D
from uuid import uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED

DISH = demo.MENU_ITEMS[0]
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
FLAG = p.SyncFlag.held_on_closed_bill


def _closed_bill(*, sent_minute: int | None) -> p.Order:
    """Two of the dish held "En espera", paid in cash and closed at 16:10, sent at `sent_minute`
    (None: never sent)."""
    check_id = uuid4()
    opened, closed = demo.at(16, 0), demo.at(16, 10)
    line = p.OrderLine(
        id=uuid4(), menu_item_id=DISH.id, name=DISH.name, qty=D("2"), price=DISH.price,
        tax_rate=DISH.tax_rate, check_id=check_id, created_at=opened, created_by=demo.ANA,
        device_id=demo.DEVICE, held=True,
        sent_at=None if sent_minute is None else demo.at(16, sent_minute),
        changed_at=p.LineChangedAt(hold=opened),
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )  # fmt: skip
    bill = compute_order(
        p.Order(
            id=uuid4(), location_id=demo.LOC, business_date=demo.TODAY, folio="C-2170",
            channel=p.OrderChannel.counter, status=p.OrderStatus.open, opened_at=opened,
            opened_by=demo.ANA, assigned_to=demo.ANA, device_id=demo.DEVICE, updated_at=closed,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line], totals=ZERO,
        )
    )  # fmt: skip
    cash = p.Payment(
        id=uuid4(), check_id=check_id, shift_id=demo.SHIFT, method=p.PaymentMethod.cash,
        amount=bill.totals.due, tip=0, created_at=closed, created_by=demo.BETO,
        device_id=demo.DEVICE,
    )  # fmt: skip
    event = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=closed, by=demo.BETO, device_id=demo.DEVICE
    )
    paid = compute_order(bill.model_copy(update={"payments": [cash]}))
    return paid.model_copy(
        update={"status": p.OrderStatus.closed, "closed_at": closed, "events": [event]}
    )


def _push(state: PosState, order: p.Order) -> PushResult:
    received = demo.at(16, 30)
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received, orders=as_json([order])
    )
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    (result,) = [r for r in results if r.id == order.id]
    return result


def test_a_held_dish_sent_after_the_close_is_stored_and_flagged() -> None:
    state = PosState()
    bill = _closed_bill(sent_minute=12)
    result = _push(state, bill)
    assert result.outcome is not PushOutcome.rejected and result.code is None, result
    assert FLAG in result.flags
    _, stored = state.orders[bill.id]
    assert stored.status is p.OrderStatus.closed
    assert stored.lines[0].sent_at == demo.at(16, 12)
    assert FLAG in stored.flags


def test_a_held_dish_sent_before_the_close_is_not_flagged() -> None:
    state = PosState()
    result = _push(state, _closed_bill(sent_minute=8))
    assert result.code is None, result
    assert FLAG not in result.flags


def test_a_held_dish_left_unsent_on_a_closed_bill_is_flagged() -> None:
    state = PosState()
    result = _push(state, _closed_bill(sent_minute=None))
    assert result.outcome is not PushOutcome.rejected and result.code is None, result
    assert FLAG in result.flags
