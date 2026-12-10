"""#502 (follow-up of #476) in the mock: a closed shift's moved sales rebuild an order as the mock
had it at the count, with the status, `closed_at` and `cancelled_at` it stored by then, as the
real server does (`pos_order.end_history`), not as they are now.

The two cases of the real server's database test (`test_shift_moved_end_history_db.py`):
Ana's shift A opens at 12:00 and Beto's B at 17:00, both known before Ana counts A at 18:00."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import END_HISTORY_MAX, PosState
from tamal_pos_core import UNCHECKED


def _shift(device: UUID, opened: int, by: UUID) -> p.Shift:
    return demo.OPEN_SHIFT.model_copy(
        update={
            "id": uuid4(), "device_id": device, "opened_at": demo.at(opened), "opened_by": by,
            "updated_at": demo.at(opened), "received": [],
        }
    )  # fmt: skip


def _push(state: PosState, received: dt.datetime, **docs: list[Any]) -> None:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received,
        **{kind: as_json(items) for kind, items in docs.items()},
    )  # fmt: skip
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results


def _closed_by_field(
    closed_at: dt.datetime, payments: list[p.Payment], device: UUID = demo.DEVICE_2
) -> p.Order:
    """A table closed with `closed_at` alone (no end event), on its own check."""
    table = demo.OPEN_ORDER
    return compute_order(
        table.model_copy(
            update={
                "id": uuid4(), "folio": "B-0950", "status": p.OrderStatus.closed,
                "closed_at": closed_at, "payments": payments, "updated_at": closed_at,
                "device_id": device,
            }
        )
    )  # fmt: skip


def _count(state: PosState, shift: p.Shift) -> None:
    close = p.ShiftClose(at=demo.at(18), by=demo.ANA, counted_cash=150000,
                         expected_cash=150000, difference=0)  # fmt: skip
    closed = shift.model_copy(update={"status": p.ShiftStatus.closed, "close": close})
    _push(state, demo.at(18), shifts=[closed])


def test_an_earlier_closed_at_pushed_after_the_count_is_listed() -> None:
    state = PosState()
    a, b = _shift(demo.DEVICE_2, 12, demo.ANA), _shift(demo.DEVICE, 17, demo.BETO)
    _push(state, demo.at(12), shifts=[a, b])
    check = demo.OPEN_ORDER.checks[0].id
    total = demo.OPEN_ORDER.totals.total

    def card(shift: p.Shift, by: UUID, device: UUID, hour: int, minute: int) -> p.Payment:
        return p.Payment(
            id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.card,
            amount=total // 2, created_at=demo.at(hour, minute), created_by=by, device_id=device,
        )  # fmt: skip

    payments = [card(b, demo.BETO, demo.DEVICE, 17, 10), card(a, demo.ANA, demo.DEVICE_2, 17, 40)]
    sale = _closed_by_field(demo.at(17, 50), payments)
    _push(state, demo.at(17, 55), orders=[sale])
    _count(state, a)
    at_count = state.shift_report(a.id)
    assert (at_count.orders_closed, at_count.moved_sales) == (1, [])
    # after the count another tablet pushes the same order closed earlier: the merge keeps the
    # earlier time, so its closing payment is now Beto's and the sale left Ana's shift
    earlier = sale.model_copy(update={"closed_at": demo.at(17, 20), "updated_at": demo.at(17, 51)})
    _push(state, demo.at(18, 30), orders=[earlier])
    now = state.shift_report(a.id)
    assert [(m.order_id, m.from_shift_id, m.to_shift_id) for m in now.moved_sales] == [
        (sale.id, a.id, b.id)
    ]
    assert (now.orders_closed, now.net_sales) == (0, 0)


def test_the_shift_a_sale_had_at_the_count_is_read_from_the_history() -> None:
    """Carlos's shift C opens at 18:10, after A closed at 18:00; his tablet closes an unpaid
    order at 18:50 with `closed_at` alone, stored before the count (the mock's clock, 17:55), so
    it was his sale. After the count Ana's tablet pushes it closed at 17:30, inside A: it is
    Ana's now, and came from Carlos. C is read only because the history says it once ended at
    18:50."""
    state = PosState()
    a = _shift(demo.DEVICE_2, 12, demo.ANA)
    c = _shift(demo.DEVICE_2, 18, demo.BETO)  # the register's next shift (the demo's own tablet
    # has a shift open all day)
    c = c.model_copy(update={"opened_at": demo.at(18, 10), "updated_at": demo.at(18, 10)})
    _push(state, demo.at(12), shifts=[a])
    _push(state, demo.at(17, 50), shifts=[c])
    q = _closed_by_field(demo.at(18, 50), [])
    _push(state, demo.at(17, 55), orders=[q])
    _count(state, a)
    at_count = state.shift_report(a.id)
    assert (at_count.orders_closed, at_count.moved_sales) == (0, [])
    earlier = q.model_copy(update={"closed_at": demo.at(17, 30), "updated_at": demo.at(18, 51)})
    _push(state, demo.at(18, 51), orders=[earlier])
    now = state.shift_report(a.id)
    assert [(m.order_id, m.from_shift_id, m.to_shift_id) for m in now.moved_sales] == [
        (q.id, c.id, a.id)
    ]
    assert now.orders_closed == 1


def test_a_change_of_the_end_columns_adds_an_entry_and_a_repeat_adds_none() -> None:
    state = PosState()
    sale = _closed_by_field(demo.at(17, 50), [])
    _push(state, demo.at(17, 55), orders=[sale])
    assert [(e.received, e.closed_at) for e in state.end_history[sale.id]] == [
        (demo.at(17, 55), demo.at(17, 50))
    ]
    _push(state, demo.at(17, 56), orders=[sale.model_copy(update={"updated_at": demo.at(17, 56)})])
    assert len(state.end_history[sale.id]) == 1  # nothing in the end columns changed
    earlier = sale.model_copy(update={"closed_at": demo.at(17, 40), "updated_at": demo.at(17, 57)})
    _push(state, demo.at(17, 57), orders=[earlier])
    assert [(e.received, e.closed_at) for e in state.end_history[sale.id]] == [
        (demo.at(17, 55), demo.at(17, 50)),
        (demo.at(17, 57), demo.at(17, 40)),
    ]


def test_an_order_that_never_ended_has_no_history() -> None:
    state = PosState()
    order = demo.OPEN_ORDER.model_copy(update={"id": uuid4(), "folio": "B-0951"})
    _push(state, demo.at(17, 55), orders=[order])
    assert order.id not in state.end_history


def test_an_order_that_had_an_end_before_the_mock_stored_it_gets_no_receipt() -> None:
    """As the trigger: `old.closed_at` set with no end receipt keeps it without one (an order
    ended before #466), so a later push of it adds neither a receipt nor a history."""
    state = PosState()
    ended = _closed_by_field(demo.at(17, 0), [])
    state.orders[ended.id] = (state._next(), ended)  # stored before the mock kept receipts
    _push(state, demo.at(17, 5), orders=[ended.model_copy(update={"closed_at": demo.at(16, 0)})])
    assert ended.id not in state.ends_received and ended.id not in state.end_history


def test_a_33rd_change_empties_the_history_for_good() -> None:
    """As the trigger: past 32 entries the history is emptied, and the order is read as now."""
    state = PosState()
    sale = _closed_by_field(demo.at(17, 0), [])
    _push(state, demo.at(17, 1), orders=[sale])
    for n in range(1, END_HISTORY_MAX):  # the merge keeps the earliest `closed_at`: each is earlier
        moved = sale.model_copy(
            update={"closed_at": demo.at(17, 0) - dt.timedelta(seconds=n),
                    "updated_at": demo.at(17, 2) + dt.timedelta(seconds=n)}
        )  # fmt: skip
        _push(state, demo.at(17, 2) + dt.timedelta(seconds=n), orders=[moved])
    assert len(state.end_history[sale.id]) == END_HISTORY_MAX
    overflow = sale.model_copy(update={"closed_at": demo.at(15, 0), "updated_at": demo.at(18, 5)})
    _push(state, demo.at(18, 5), orders=[overflow])
    assert state.end_history[sale.id] == []
    again = sale.model_copy(update={"closed_at": demo.at(14, 0), "updated_at": demo.at(18, 6)})
    _push(state, demo.at(18, 6), orders=[again])
    assert state.end_history[sale.id] == []  # for good
