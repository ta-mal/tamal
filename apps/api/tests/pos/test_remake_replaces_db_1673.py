"""#1673 (contract v0.144.0, proposed, recommended default "reemplazar"): a "Rehacer" on a dish
still open in Cocina replaces its ticket. The server stores each remake as the tablet made it,
its `data.replaces` (the earlier REHACER it replaces) included, never rewrites the first ticket's
facts, and two tablets (the waiter's remakes, the Cocina's "Listo") end the same in either order
of arrival, whatever their clocks say."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from pydantic import JsonValue
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import replacements
from tamal_pos_core.remakes import remake_totals

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
STATION = UUID(int=30)


def _sent(order: p.Order) -> p.Order:
    sent_at = order.opened_at + dt.timedelta(minutes=1)
    return order.model_copy(
        update={"lines": [line.model_copy(update={"sent_at": sent_at}) for line in order.lines]}
    )


def _remake(
    device: UUID, by: UUID, at: dt.datetime, line: UUID, replaces: UUID | None
) -> p.OrderEvent:
    data: dict[str, JsonValue] = {"line_id": str(line), "station_id": str(STATION)}
    if replaces is not None:
        data["replaces"] = str(replaces)
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.line_remade,
        at=at,
        by=by,
        device_id=device,
        note="Sin cebolla",
        data=data,
    )


def _ready(device: UUID, by: UUID, at: dt.datetime, lines: list[UUID]) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_ready,
        at=at,
        by=by,
        device_id=device,
        data={"station_id": str(STATION), "line_ids": [str(x) for x in lines]},
    )


@pytest.mark.parametrize("first", ["waiter", "cocina"])
def test_two_tablets_replace_the_open_ticket_alike_in_either_order(rig: Rig, first: str) -> None:
    waiter_tablet, cocina_tablet = rig.device(), rig.device()
    cook = rig.person("kitchen")
    waiter = rig.person("cashier")
    base = _sent(paid_order(rig, waiter_tablet, waiter, on(DAY, 13), 2800, 1500))
    rig.sent_on_order_day = True
    try:
        _, answer = pushed(rig, waiter_tablet, [base])
    finally:
        rig.sent_on_order_day = False
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    gringa, taco = base.lines[0].id, base.lines[1].id
    when = on(DAY, 13) + dt.timedelta(minutes=5)
    # The waiter remakes the Gringa twice ("sin cebolla", then "ni queso"); the second names the
    # first. The Cocina tablet, its clock 10 minutes behind, marks only the taco Listo.
    one = _remake(waiter_tablet, waiter, when, gringa, None)
    two = _remake(waiter_tablet, waiter, when + dt.timedelta(minutes=1), gringa, one.id)
    ready = _ready(cocina_tablet, cook, when - dt.timedelta(minutes=10), [taco])
    later = when + dt.timedelta(minutes=1)
    from_waiter = edited(base, events=[*base.events, one, two], updated_at=later)
    from_cocina = edited(base, events=[*base.events, ready], updated_at=later)
    arrivals = [(waiter_tablet, from_waiter), (cocina_tablet, from_cocina)]
    if first == "cocina":
        arrivals.reverse()

    rig.sent_on_order_day = True
    try:
        for tablet, document in arrivals:
            _, answer = pushed(rig, tablet, [document])
            assert answer.results[0].outcome in {PushOutcome.applied, PushOutcome.merged}
    finally:
        rig.sent_on_order_day = False

    stored = rig.stored(base.id)
    assert stored is not None
    kept = {e.id: e for e in stored.events}
    # Stored as the tablets made them: the pointer kept, the first ticket's facts untouched.
    assert kept[two.id].data == two.data
    assert kept[one.id].data == one.data
    assert (kept[ready.id].at, kept[ready.id].data) == (ready.at, ready.data)
    assert [x.sent_at for x in stored.lines] == [x.sent_at for x in base.lines]
    got = replacements(stored, staff={})
    assert got.first_tickets == {gringa}
    assert got.remakes == {one.id}
    assert got.replacing == {one.id, two.id}
    assert remake_totals([stored])[0] == 2
