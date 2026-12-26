"""#1597 (proposed): "Rehacer" on a sent dish is a `line_remade` event stored with its order
(migration 20261226110000). The server writes what the dish thrown away cost (`waste_cost`, the
dish's recipe cost on the order's business date x the line's quantity) when it first stores the
event, ignores what a device writes there, and never changes it. The bill does not change. A
remake pushed in the name of someone with no PIN session on that tablet is stored, marked
`unproven` and flagged."""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


@pytest.fixture
def recipe_cost(rig: Rig) -> Iterator[None]:
    """The rig's dish costs $31.50 a portion at its location on `DAY` (the day's cost snapshot the
    costing routes read); the row is taken away after the test."""
    row = uuid4()
    with psycopg.connect(rig.db_url) as admin:
        admin.execute(
            "insert into public.dish_cost_snapshot (id, tenant_id, menu_item_id, location_id, date,"
            " cost, price_net, margin, confidence) values (%s, %s, %s, %s, %s, 3150, 2414, -736,"
            " 'confirmed')",
            (row, rig.tenant, rig.item, rig.here, DAY),
        )
    try:
        yield
    finally:
        with psycopg.connect(rig.db_url) as admin:
            admin.execute("delete from public.dish_cost_snapshot where id = %s", (row,))


def _remake(device: UUID, by: UUID, at: dt.datetime, line: UUID) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.line_remade,
        at=at,
        by=by,
        device_id=device,
        note="Sin cebolla",
        reason_code="cliente",
        data={"line_id": str(line), "station_id": str(uuid4())},
    )


def _sent(order: p.Order) -> p.Order:
    """The order with its dishes sent to the kitchen a minute after it opened: only a sent dish
    can be remade (an unsent one's remake gets no cost)."""
    sent_at = order.opened_at + dt.timedelta(minutes=1)
    return order.model_copy(
        update={"lines": [line.model_copy(update={"sent_at": sent_at}) for line in order.lines]}
    )


def _event(order: p.Order | None, event_id: UUID) -> p.OrderEvent:
    assert order is not None
    (found,) = [e for e in order.events if e.id == event_id]
    return found


@pytest.mark.usefixtures("recipe_cost")
def test_a_remake_is_stored_at_its_recipe_cost_and_the_bill_stays(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("cashier")
    base = _sent(paid_order(rig, tablet, waiter, on(DAY, 13), 2800, qty="2"))
    when = on(DAY, 13) + dt.timedelta(minutes=40)
    # The tablet claims a cost of its own: the server writes the recipe's.
    remake = _remake(tablet, waiter, when, base.lines[0].id).model_copy(update={"waste_cost": 1})
    rig.sent_on_order_day = True
    try:
        pushed(rig, tablet, [base])
        before = rig.stored(base.id)
        _, answer = pushed(
            rig, tablet, [edited(base, events=[*base.events, remake], updated_at=when)]
        )
    finally:
        rig.sent_on_order_day = False
    (result,) = answer.results
    assert result.outcome in {PushOutcome.applied, PushOutcome.merged}, result
    assert SyncFlag.identity_unverified not in result.flags
    stored = rig.stored(base.id)
    kept = _event(stored, remake.id)
    assert (kept.note, kept.reason_code, kept.data["line_id"]) == (
        "Sin cebolla",
        "cliente",
        str(base.lines[0].id),
    )
    assert kept.waste_cost == 6300, "2 x $31.50"
    assert kept.unproven is False
    assert stored is not None and before is not None
    assert stored.totals == before.totals, "the bill does not change"
    assert [x.id for x in stored.lines] == [x.id for x in before.lines]


@pytest.mark.usefixtures("recipe_cost")
def test_the_cost_is_set_once(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("cashier")
    base = _sent(paid_order(rig, tablet, waiter, on(DAY, 13), 2800))
    when = on(DAY, 13) + dt.timedelta(minutes=40)
    remake = _remake(tablet, waiter, when, base.lines[0].id)
    document = edited(base, events=[*base.events, remake], updated_at=when)
    rig.sent_on_order_day = True
    try:
        pushed(rig, tablet, [document])
        with psycopg.connect(rig.db_url) as admin:  # the recipe gets dearer afterwards
            admin.execute(
                "update public.dish_cost_snapshot set cost = 9999 where menu_item_id = %s"
                " and location_id = %s and date = %s",
                (rig.item, rig.here, DAY),
            )
        later = edited(document, updated_at=when + dt.timedelta(minutes=1))
        pushed(rig, tablet, [later])
    finally:
        rig.sent_on_order_day = False
    assert _event(rig.stored(base.id), remake.id).waste_cost == 3150


def test_a_dish_with_no_recipe_cost_is_stored_with_none(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("cashier")
    base = _sent(paid_order(rig, tablet, waiter, on(DAY, 13), 2800))
    when = on(DAY, 13) + dt.timedelta(minutes=40)
    remake = _remake(tablet, waiter, when, base.lines[0].id)
    rig.sent_on_order_day = True
    try:
        pushed(rig, tablet, [edited(base, events=[*base.events, remake], updated_at=when)])
    finally:
        rig.sent_on_order_day = False
    assert _event(rig.stored(base.id), remake.id).waste_cost is None


def test_a_remake_in_someone_elses_name_is_stored_marked_and_flagged(rig: Rig) -> None:
    tablet = rig.device()
    waiter, other = rig.person("cashier"), rig.person("waiter")
    base = _sent(paid_order(rig, tablet, waiter, on(DAY, 13), 2800))
    when = on(DAY, 13) + dt.timedelta(minutes=40)
    forged = _remake(tablet, other, when, base.lines[0].id)
    rig.sent_on_order_day = True
    try:
        pushed(rig, tablet, [base])
        # Only the waiter typed a PIN on this tablet; the remake names another person.
        rig.push(
            tablet,
            sessions=[rig.session(tablet, waiter, when - dt.timedelta(minutes=1))],
            sent=when,
        )
        was, rig.prove = rig.prove, False
        try:
            answer = rig.push(
                tablet,
                orders=[edited(base, events=[*base.events, forged], updated_at=when)],
                sent=when,
            )
        finally:
            rig.prove = was
    finally:
        rig.sent_on_order_day = False
    (result,) = answer.results
    assert result.outcome in {PushOutcome.applied, PushOutcome.merged}, "never refused"
    assert SyncFlag.identity_unverified in result.flags
    assert _event(rig.stored(base.id), forged.id).unproven is True


@pytest.mark.usefixtures("recipe_cost")
def test_the_cost_reader_answers_only_its_pairs_at_the_device_location(rig: Rig) -> None:
    """`app.pos_push_dish_costs` (security review round 1): the pairs asked, never every dish on
    every day; a dish id of no dish of the device's tenant gives nothing; past 200 pairs nothing
    more is read."""
    tablet = rig.device()
    stranger = uuid4()
    other_day = DAY + dt.timedelta(days=1)
    query = "select item_id, on_day, cost from app.pos_push_dish_costs(%s, %s, %s)"
    with psycopg.connect(rig.db_url) as admin:
        admin.execute("set role service_role")
        asked = admin.execute(query, (tablet, [rig.item, stranger], [DAY, other_day])).fetchall()
        crossed = admin.execute(query, (tablet, [stranger, rig.item], [DAY, other_day])).fetchall()
        padded = admin.execute(
            query, (tablet, [*([stranger] * 200), rig.item], [*([other_day] * 200), DAY])
        ).fetchall()
    assert asked == [(rig.item, DAY, 3150)]
    assert crossed == [], "the rig's dish on the other day has no cost; no cross product"
    assert padded == [], "the 201st pair is not read"
