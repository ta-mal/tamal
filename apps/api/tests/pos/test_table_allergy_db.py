"""#1775 (proposed, recommended default, waiter loop r39): "Alergia en la mesa" on the server
(migration 20261229000000). A `table_allergy` event is stored with its order like any event, its
allergens and typed words answered back as sent; two tablets that each mark the table leave the
server with both marks in either order of arrival, and a push that does not carry a mark never
drops it."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from pydantic import JsonValue
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import table_allergy

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


def _mark(
    device: UUID, by: UUID, at: dt.datetime, allergens: list[str], note: str | None
) -> p.OrderEvent:
    codes: list[JsonValue] = [*allergens]
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.table_allergy,
        at=at,
        by=by,
        device_id=device,
        note=note,
        data={"allergens": codes},
    )


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_tablets_marking_the_table_keep_both_marks_in_either_order(
    rig: Rig, first: str
) -> None:
    a, b = rig.device(), rig.device()
    waiter = rig.person("cashier")
    base = paid_order(rig, a, waiter, on(DAY, 13), 2800, 1500)
    # The pushes are sent on the order's day, so its clocks are no skew.
    rig.sent_on_order_day = True
    try:
        _check_both_marks(rig, a, b, waiter, base, first)
    finally:
        rig.sent_on_order_day = False


def _check_both_marks(rig: Rig, a: UUID, b: UUID, waiter: UUID, base: p.Order, first: str) -> None:
    _, answer = pushed(rig, a, [base])
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]

    early = on(DAY, 13) + dt.timedelta(minutes=5)
    late = early + dt.timedelta(minutes=2)
    from_a = edited(
        base, events=[*base.events, _mark(a, waiter, early, ["peanut"], None)], updated_at=early
    )
    from_b = edited(
        base, events=[*base.events, _mark(b, waiter, late, ["shellfish"], "Fresa")], updated_at=late
    )
    arrivals = [(a, from_a), (b, from_b)] if first == "a" else [(b, from_b), (a, from_a)]
    for tablet, document in arrivals:
        _, answer = pushed(rig, tablet, [document])
        assert answer.results[0].outcome in {PushOutcome.applied, PushOutcome.merged}
        assert answer.results[0].flags == [], answer.results[0]

    # A tablet that never saw either mark pushes the order again: nothing is dropped.
    stale = edited(base, updated_at=late + dt.timedelta(minutes=1))
    pushed(rig, a, [stale])

    stored = rig.stored(base.id)
    assert stored is not None
    marks = [e for e in stored.events if e.kind is p.OrderEventKind.table_allergy]
    assert len(marks) == 2
    found = table_allergy(stored)
    assert found is not None
    assert found.allergens == ["peanut", "shellfish"]
    assert found.others == ["Fresa"]
