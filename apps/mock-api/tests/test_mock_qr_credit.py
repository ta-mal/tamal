"""#1058: a guest paying by QR is asked only what the table still owes, after what a check the last
split dropped holds above its own due (the tablet's `netDues`, #1054; vectors `net_dues.json`)."""

from uuid import uuid4

from qr_rig import ZERO, bill, new_order, new_token, push, start, stored

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.qr_pay import GuestBill, GuestCheckoutStarted
from tamal_mock_api import demo


def _table_with_a_dropped_payment(paid_share: int) -> tuple[p.Order, str]:
    """Check 1 owes the whole order; check 2 was dropped by a later split and holds
    `paid_share` percent of that total (a card payment made before it was dropped)."""
    order = new_order(uuid4(), checks=1)
    dropped = p.Check(id=uuid4(), seq=2, status=p.CheckStatus.paid, in_split=False, totals=ZERO)
    paid = order.totals.total * paid_share // 100
    payment = p.Payment(
        id=uuid4(),
        check_id=dropped.id,
        shift_id=demo.SHIFT,
        method=p.PaymentMethod.card,
        amount=paid,
        created_at=order.updated_at,
        created_by=demo.BETO,
        device_id=demo.DEVICE_2,
    )
    held = compute_order(
        order.model_copy(update={"checks": [*order.checks, dropped], "payments": [payment]})
    )
    push(held)
    assert order.table_id is not None
    return held, new_token(order.table_id)


def test_the_guest_is_charged_what_the_table_still_owes() -> None:
    order, token = _table_with_a_dropped_payment(40)
    credit = -next(c for c in order.checks if c.in_split is False).totals.due
    owed = order.checks[0].totals.due - credit
    assert credit > 0 and owed > 0
    shown = GuestBill.model_validate(bill(token).json()).checks[0]
    assert shown.due == owed and shown.can_pay
    started = start(token, order.checks[0].id)
    assert started.status_code == 201, started.text
    answer = GuestCheckoutStarted.model_validate(started.json())
    assert answer.checkout.amount == owed
    (event,) = [e for e in stored(order.id).events if e.kind.value == "qr_checkout_started"]
    assert event.data["amount"] == owed


def test_a_check_the_credit_covers_has_nothing_to_pay() -> None:
    order, token = _table_with_a_dropped_payment(100)
    shown = GuestBill.model_validate(bill(token).json()).checks[0]
    assert (shown.can_pay, shown.cannot_pay) == (False, "nothing_due")
    refused = start(token, order.checks[0].id)
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "nothing_due")
