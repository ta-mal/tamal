"""Contract v0.17 in the mock (#383): a closed shift's report lists a sale that moved after its
count, by when the mock first stored each fact.

ERMO's example: Ana's shift closes at 18:00 with its cash counted. A sale her tablet closed at
17:45 was paid by card into Beto's later shift on another tablet, which reaches the mock only
at 18:30: at the count the payment was a stray and the sale was Ana's; now it is Beto's, and
Ana's report says so ("Venta de $50 movida al turno de Beto")."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE, PosState
from tamal_pos_core import UNCHECKED

client = TestClient(app)


def _shift(device: UUID, opened: int, by: UUID) -> p.Shift:
    return demo.OPEN_SHIFT.model_copy(
        update={
            "id": uuid4(), "device_id": device, "opened_at": demo.at(opened), "opened_by": by,
            "updated_at": demo.at(opened), "received": [],
        }
    )  # fmt: skip


def _push(state: PosState, received: dt.datetime, **docs: list[Any]) -> None:
    """One push the mock receives at `received` (its own clock)."""
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received,
        **{kind: as_json(items) for kind, items in docs.items()},
    )  # fmt: skip
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results


def test_a_sale_moved_by_a_shift_that_arrives_after_the_count_is_listed() -> None:
    state = PosState()
    ana = _shift(demo.DEVICE_2, 12, demo.ANA)
    beto = _shift(demo.DEVICE, 17, demo.BETO)
    table = demo.OPEN_ORDER  # 600.00 on one check, sent to the kitchen
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=demo.at(17, 45), by=demo.ANA,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    card = p.Payment(
        id=uuid4(), check_id=table.checks[0].id, shift_id=beto.id, method=p.PaymentMethod.card,
        amount=table.totals.total, created_at=demo.at(17, 45), created_by=demo.BETO,
        device_id=demo.DEVICE,
    )  # fmt: skip
    sale = compute_order(
        table.model_copy(
            update={
                "id": uuid4(), "folio": "B-0901", "status": p.OrderStatus.closed,
                "closed_at": demo.at(17, 45), "events": [*table.events, closing],
                "payments": [card], "updated_at": demo.at(17, 45),
            }
        )
    )  # fmt: skip
    _push(state, demo.at(12), shifts=[ana])
    _push(state, demo.at(17, 50), orders=[sale])
    count = p.ShiftClose(at=demo.at(18), by=demo.ANA, counted_cash=150000,
                         expected_cash=150000, difference=0)  # fmt: skip
    closed = ana.model_copy(update={"status": p.ShiftStatus.closed, "close": count})
    _push(state, demo.at(18), shifts=[closed])
    at_count = state.shift_report(ana.id)
    assert at_count.orders_closed == 1 and at_count.moved_sales == []
    assert [s.payment_id for s in at_count.stray_payments] == [card.id]
    _push(state, demo.at(18, 30), shifts=[beto])  # Beto's shift arrives after Ana's count
    now = state.shift_report(ana.id)
    assert now.moved_sales == [
        p.MovedSale(
            order_id=sale.id, folio="B-0901", amount=sale.totals.total, from_shift_id=ana.id,
            to_shift_id=beto.id, other_cashier_id=demo.BETO,
        )
    ]  # fmt: skip
    assert (now.orders_closed, now.net_sales, now.stray_payments) == (0, 0, [])
    assert (now.expected_cash, now.counted_cash) == (at_count.expected_cash, 150000)
    assert demo.BETO in now.staff_names
    assert state.shift_report(beto.id).orders_closed == 1


def test_an_earlier_cancel_moves_a_sale_ended_only_by_closed_at() -> None:
    """#466 case 2 in the mock. Ana's register closes a table unpaid at 17:45 with `closed_at`
    alone (no end event); the mock stores it before Ana's count, so it is her sale. After the
    count Beto's tablet pushes a cancel of it stamped 17:30, while his shift was open: the first
    end is now his, and Ana's report lists the sale leaving."""
    state = PosState()
    beto = _shift(demo.DEVICE, 11, demo.BETO)
    ana = _shift(demo.DEVICE_2, 12, demo.ANA)
    _push(state, demo.at(12), shifts=[beto, ana])
    table = demo.OPEN_ORDER
    sale = compute_order(
        table.model_copy(
            update={
                "id": uuid4(), "folio": "B-0902", "status": p.OrderStatus.closed,
                "closed_at": demo.at(17, 45), "device_id": demo.DEVICE_2,
                "updated_at": demo.at(17, 45),
            }
        )
    )  # fmt: skip
    _push(state, demo.at(17, 50), orders=[sale])
    count = p.ShiftClose(at=demo.at(18), by=demo.ANA, counted_cash=150000,
                         expected_cash=150000, difference=0)  # fmt: skip
    _push(state, demo.at(18), shifts=[ana.model_copy(update={"status": p.ShiftStatus.closed,
                                                              "close": count})])  # fmt: skip
    assert state.shift_report(ana.id).orders_closed == 1
    cancel = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.cancelled, at=demo.at(17, 30), by=demo.BETO,
        device_id=demo.DEVICE,
    )  # fmt: skip
    cancelled = sale.model_copy(
        update={
            "status": p.OrderStatus.cancelled, "closed_at": None, "cancelled_at": cancel.at,
            "events": [*sale.events, cancel], "updated_at": demo.at(18, 30),
        }
    )  # fmt: skip
    _push(state, demo.at(18, 30), orders=[cancelled])
    now = state.shift_report(ana.id)
    assert now.orders_closed == 0
    assert [(m.order_id, m.from_shift_id, m.to_shift_id) for m in now.moved_sales] == [
        (sale.id, ana.id, beto.id)
    ]


def test_the_report_route_carries_moved_sales() -> None:
    answer = client.get(f"/v1/shifts/{demo.SHIFT}")
    assert answer.status_code == 200, answer.text
    assert answer.json()["moved_sales"] == [] and answer.json()["moved_sales_omitted"] == 0
    assert p.ShiftReport.model_validate(answer.json()) == STATE.shift_report(demo.SHIFT)
