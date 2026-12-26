"""#1539 items 4 and 7 in the mock: the receipt of a line's void is the database's
(`pos_order_line_stamp_void_received`): set when the void is stored, kept when the same one comes
back, by the mock's clock and never the tablet's stamp. The merge orders a take-off against the
fold and the carry by it (`tamal_pos_core.fold_receipts`)."""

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


def test_a_void_is_received_by_the_mocks_clock_once() -> None:
    state = PosState()
    table = demo.OPEN_ORDER
    sale = compute_order(table.model_copy(update={"id": uuid4(), "updated_at": demo.at(13)}))
    first = sale.lines[0]
    _push(state, demo.at(13), orders=[sale])
    assert first.id not in state.voids_received
    # A fast clock stamps the take-off an hour ahead; the mock receives it at 14:31.
    off = p.LineVoid(at=demo.at(15, 30), by=demo.BETO, reason_code="wrong_item", was_prepared=False)
    taken = compute_order(
        sale.model_copy(
            update={
                "lines": [first.model_copy(update={"void": off}), *sale.lines[1:]],
                "updated_at": demo.at(14, 30),
            }
        )
    )
    _push(state, demo.at(14, 31), orders=[taken])
    assert state.voids_received[first.id] == demo.at(14, 31)
    _push(state, demo.at(15), orders=[taken])  # the same one again: kept
    assert state.voids_received[first.id] == demo.at(14, 31)
