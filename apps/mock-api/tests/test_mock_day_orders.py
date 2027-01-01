"""Contract v0.97.0 in the mock (#1507, proposed): the snapshot's `shift_orders` also carries every
order no longer open of the location's business today, whatever shift it was paid in (a closed
one included), and `payment_shifts` names that closed shift; an order of another day is not
sent once its shift closed."""

import datetime as dt
from uuid import uuid4

from tamal_contracts import pos as p
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import business_date

NOW = dt.datetime(2026, 12, 25, 21, 0, tzinfo=dt.UTC)


def test_the_snapshot_carries_the_days_orders_of_a_closed_shift() -> None:
    state = PosState()
    here = state.location[1]
    today = business_date(NOW, here.timezone, here.business_day_cutoff)
    (_, opened) = state.shifts[demo.SHIFT]
    closed = opened.model_copy(
        update={
            "id": uuid4(),
            "status": p.ShiftStatus.closed,
            "close": p.ShiftClose(
                at=NOW - dt.timedelta(hours=1), by=opened.opened_by, counted=[],
                counted_cash=0, expected_cash=0, difference=0,
            ),
        }
    )  # fmt: skip
    state.shifts[closed.id] = (state._next(), closed)
    paid = [o for _, o in state.orders.values() if o.status is p.OrderStatus.closed and o.payments]
    template = paid[0]

    def sold(day: dt.date) -> p.Order:
        payments = [pay.model_copy(update={"shift_id": closed.id}) for pay in template.payments]
        order = template.model_copy(
            update={"id": uuid4(), "business_date": day, "payments": payments}
        )
        state.orders[order.id] = (state._next(), order)
        return order

    mine, yesterday = sold(today), sold(today - dt.timedelta(days=1))
    # TM-1844: the week's closed bills travel too: today and the 6 business days before
    week = sold(today - dt.timedelta(days=6))
    older = sold(today - dt.timedelta(days=7))
    sent = {o.id for o in state.shift_orders(NOW)}
    assert {mine.id, yesterday.id, week.id} <= sent
    assert older.id not in sent
    assert closed.id in {s.id for s in state.payment_shifts(NOW)}
