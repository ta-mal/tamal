"""Contract v0.19 in the mock (#410, ERMO's "Count open days"): the register's next drawer is
counted in the location's open days. Saturday's shift is counted; the location closes Sunday to
Tuesday; on Wednesday a waiter tablet takes 200.00 cash into Saturday's shift while Wednesday's
shift is open on the register. The cash is Wednesday's, in the report and in the snapshot."""

import datetime as dt
from typing import Any
from uuid import uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED

SAT = dt.date(2026, 12, 5)
WED = SAT + dt.timedelta(days=4)


def _push(state: PosState, received: dt.datetime, **docs: list[Any]) -> None:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received,
        **{kind: as_json(items) for kind, items in docs.items()},
    )  # fmt: skip
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results


def _shift(day: dt.date) -> p.Shift:
    return demo.OPEN_SHIFT.model_copy(
        update={
            "id": uuid4(), "business_date": day, "opened_at": demo.at(12, day=day),
            "updated_at": demo.at(12, day=day), "received": [],
        }
    )  # fmt: skip


def test_the_mock_counts_open_days_for_the_next_drawer() -> None:
    state = PosState()
    saturday, wednesday = _shift(SAT), _shift(WED)
    _push(state, demo.at(12, day=SAT), shifts=[saturday])
    count = p.ShiftClose(at=demo.at(23, day=SAT), by=saturday.opened_by, counted_cash=150000,
                         expected_cash=150000, difference=0)  # fmt: skip
    closed = saturday.model_copy(update={"status": p.ShiftStatus.closed, "close": count})
    _push(state, demo.at(23, day=SAT), shifts=[closed])
    _push(state, demo.at(12, day=WED), shifts=[wednesday])
    table = demo.OPEN_ORDER
    taken = demo.at(13, day=WED)
    cash = p.Payment(
        id=uuid4(), check_id=table.checks[0].id, shift_id=saturday.id,
        method=p.PaymentMethod.cash, amount=table.totals.total, created_at=taken,
        created_by=demo.BETO, device_id=demo.DEVICE_2,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=taken, by=demo.BETO,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    sale = compute_order(
        table.model_copy(
            update={
                "id": uuid4(), "folio": "B-0910", "status": p.OrderStatus.closed,
                "closed_at": taken, "events": [*table.events, closing], "payments": [cash],
                "updated_at": taken,
            }
        )
    )  # fmt: skip
    _push(state, taken, orders=[sale])
    amount = table.totals.total
    # open every day: four calendar days, past the bound, so the cash stays Saturday's
    assert state.shift_report(saturday.id).expected_cash == 150000 + amount
    assert state.shift_report(wednesday.id).expected_cash == wednesday.opening_float
    assert sale.id not in {o.id for o in state.shift_orders()}
    state.change_location(demo.LOCATION.model_copy(update={"closed_weekdays": [1, 2, 7]}))
    sat_report = state.shift_report(saturday.id)
    wed_report = state.shift_report(wednesday.id)
    assert (sat_report.expected_cash, sat_report.difference) == (150000, 0)
    assert wed_report.expected_cash == wednesday.opening_float + amount
    assert [c.payment_id for c in wed_report.paid_into_closed] == [cash.id]
    # a tablet that starts on Wednesday gets the order and Saturday's shift
    assert sale.id in {o.id for o in state.shift_orders()}
    assert saturday.id in {s.id for s in state.payment_shifts()}


def _sale(shift: p.Shift, taken: dt.datetime) -> p.Order:
    """The demo table, paid in cash into `shift` at `taken` on a waiter tablet, and closed."""
    table = demo.OPEN_ORDER
    cash = p.Payment(
        id=uuid4(), check_id=table.checks[0].id, shift_id=shift.id,
        method=p.PaymentMethod.cash, amount=table.totals.total, created_at=taken,
        created_by=demo.BETO, device_id=demo.DEVICE_2,
    )  # fmt: skip
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=taken, by=demo.BETO,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    return compute_order(
        table.model_copy(
            update={
                "id": uuid4(), "folio": "B-0911", "status": p.OrderStatus.closed,
                "closed_at": taken, "events": [*table.events, closing], "payments": [cash],
                "updated_at": taken,
            }
        )
    )  # fmt: skip


def test_the_mock_hands_cash_taken_on_a_closed_sunday_to_wednesdays_drawer() -> None:
    """ERMO's #410 example as he answered it (2026-12-10): the cash is taken on Sunday, when
    no shift is open, and is handed in to Wednesday's drawer once Wednesday opens."""
    state = PosState()
    state.change_location(demo.LOCATION.model_copy(update={"closed_weekdays": [1, 2, 7]}))
    saturday, wednesday = _shift(SAT), _shift(WED)
    _push(state, demo.at(12, day=SAT), shifts=[saturday])
    count = p.ShiftClose(at=demo.at(23, day=SAT), by=saturday.opened_by, counted_cash=150000,
                         expected_cash=150000, difference=0)  # fmt: skip
    closed = saturday.model_copy(update={"status": p.ShiftStatus.closed, "close": count})
    _push(state, demo.at(23, day=SAT), shifts=[closed])
    sunday = demo.at(13, day=SAT + dt.timedelta(days=1))
    sale = _sale(saturday, sunday)
    _push(state, sunday, orders=[sale])
    amount = sale.totals.total
    # Monday: no shift has opened since, so Saturday's report holds the cash and is short
    assert state.shift_report(saturday.id).difference == -amount
    _push(state, demo.at(12, day=WED), shifts=[wednesday])
    sat_report = state.shift_report(saturday.id)
    wed_report = state.shift_report(wednesday.id)
    assert (sat_report.expected_cash, sat_report.difference) == (150000, 0)
    assert wed_report.expected_cash == wednesday.opening_float + amount
    assert [c.payment_id for c in wed_report.paid_into_closed] == [sale.payments[0].id]
    assert sale.id in {o.id for o in state.shift_orders()}
    assert saturday.id in {s.id for s in state.payment_shifts()}
