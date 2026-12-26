"""#1560 in the mock: the receipt of a payment's reversal is the database's
(`pos_payment_stamp_reversal_received`): set when the reversal is stored, again when a different
reversal replaces it, and kept when the same one comes back.
The shift report reads it to list a refund stored after the paying shift's close."""

import datetime as dt
from typing import Any
from uuid import uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED


def _push(state: PosState, received: dt.datetime, **docs: list[Any]) -> None:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received,
        **{kind: as_json(items) for kind, items in docs.items()},
    )  # fmt: skip
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results


def _sale(back: p.PaymentReversal | None) -> p.Order:
    table = demo.OPEN_ORDER
    card = p.Payment(
        id=table.id, check_id=table.checks[0].id, shift_id=demo.OPEN_SHIFT.id,
        method=p.PaymentMethod.card, amount=table.totals.total, created_at=demo.at(13),
        created_by=demo.BETO, device_id=demo.DEVICE, reversal=back,
    )  # fmt: skip
    return compute_order(
        table.model_copy(update={"id": table.id, "payments": [card], "updated_at": demo.at(13)})
    )


def _back(hour: int, minute: int) -> p.PaymentReversal:
    return p.PaymentReversal(at=demo.at(hour, minute), by=demo.BETO, reason_code="wrong_method")


def test_a_replacing_reversal_is_a_new_receipt_and_the_same_one_is_not() -> None:
    state = PosState()
    sale = _sale(None).model_copy(update={"id": uuid4()})
    pay_id = sale.payments[0].id
    _push(state, demo.at(13), orders=[sale])
    assert pay_id not in state.reversals_received
    later = sale.model_copy(
        update={"payments": [sale.payments[0].model_copy(update={"reversal": _back(14, 30)})]}
    )
    _push(state, demo.at(14, 31), orders=[later])
    assert state.reversals_received[pay_id] == demo.at(14, 31)
    _push(state, demo.at(15), orders=[later])  # the same one again: kept
    assert state.reversals_received[pay_id] == demo.at(14, 31)
    earlier = sale.model_copy(
        update={"payments": [sale.payments[0].model_copy(update={"reversal": _back(14, 0)})]}
    )
    _push(state, demo.at(16), orders=[earlier])  # an earlier one replaces it: a new receipt
    assert state.reversals_received[pay_id] == demo.at(16)
