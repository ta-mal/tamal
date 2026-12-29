"""#1811 (contract note TM-1811, approved by ERMO 2026-12-27, waiter loop r47, "pasar-a-estacion"):
"Pasar a…" is a `kitchen_moved` event stored with its order like any other (migration
20261230030000). The line is not rewritten. A move by a person without `pos.kitchen` is stored and
flagged `permission_missing`; a move to a station that is not one of the device's location
(archived ones count as its own) is stored and flagged `sync_conflict`; never refused. Two
tablets in either order of arrival end the same."""

import datetime as dt
from collections.abc import Iterator
from dataclasses import dataclass
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import kitchen_ready_lines, line_stations

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 2)


@dataclass(frozen=True)
class Stations:
    kitchen: UUID
    bar: UUID
    archived: UUID
    elsewhere: UUID
    """The bar of the tenant's other location."""


@pytest.fixture
def stations(rig: Rig) -> Iterator[Stations]:
    made = Stations(uuid4(), uuid4(), uuid4(), uuid4())
    with psycopg.connect(rig.db_url, autocommit=True) as admin:
        admin.execute(
            """insert into public.prep_station (id, tenant_id, location_id, name, kind, is_active)
               values (%s, %s, %s, 'Cocina 1811', 'kitchen', true),
                      (%s, %s, %s, 'Barra 1811', 'bar', true),
                      (%s, %s, %s, 'Postres 1811', 'kitchen', false),
                      (%s, %s, %s, 'Barra allá 1811', 'bar', true)""",
            (
                made.kitchen, rig.tenant, rig.here,
                made.bar, rig.tenant, rig.here,
                made.archived, rig.tenant, rig.here,
                made.elsewhere, rig.tenant, rig.there,
            ),
        )  # fmt: skip
    try:
        yield made
    finally:
        with psycopg.connect(rig.db_url, autocommit=True) as admin:
            admin.execute(
                "delete from public.prep_station where id = any(%s)",
                ([made.kitchen, made.bar, made.archived, made.elsewhere],),
            )


def _sent(rig: Rig, tablet: UUID, waiter: UUID, at: Stations) -> p.Order:
    """A paid order whose one dish was sent to Cocina at 13:05."""
    order = paid_order(rig, tablet, waiter, on(DAY, 13), 2800)
    sent_at = on(DAY, 13) + dt.timedelta(minutes=5)
    line = order.lines[0].model_copy(update={"station_id": at.kitchen, "sent_at": sent_at})
    sent = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.sent,
        at=sent_at,
        by=waiter,
        device_id=tablet,
        data={"station_id": str(at.kitchen), "line_ids": [str(line.id)]},
    )
    return edited(order, lines=[line], events=[*order.events, sent])


def _move(device: UUID, by: UUID, at: dt.datetime, line: UUID, frm: UUID, to: str) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_moved,
        at=at,
        by=by,
        device_id=device,
        data={"line_id": str(line), "from_station_id": str(frm), "to_station_id": to},
    )


def _ready(device: UUID, by: UUID, at: dt.datetime, station: UUID, line: UUID) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_ready,
        at=at,
        by=by,
        device_id=device,
        data={"station_id": str(station), "line_ids": [str(line)]},
    )


def test_a_move_is_stored_and_the_line_is_not_rewritten(rig: Rig, stations: Stations) -> None:
    tablet = rig.device()
    cook = rig.person("kitchen")
    waiter = rig.person("cashier")
    order = _sent(rig, tablet, waiter, stations)
    line = order.lines[0]
    move = _move(
        tablet, cook, on(DAY, 13) + dt.timedelta(minutes=8), line.id, stations.kitchen,
        str(stations.bar),
    )  # fmt: skip
    order = edited(order, events=[*order.events, move])

    _, answer = pushed(rig, tablet, [order])

    (result,) = answer.results
    assert result.outcome is PushOutcome.applied, result
    assert p.SyncFlag.permission_missing not in result.flags, result
    assert p.SyncFlag.sync_conflict not in result.flags, result
    stored = rig.stored(order.id)
    assert stored is not None
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.kitchen_moved]
    assert (kept.id, kept.by, kept.at, kept.data) == (move.id, cook, move.at, move.data)
    (kept_line,) = stored.lines
    assert (kept_line.station_id, kept_line.sent_at) == (stations.kitchen, line.sent_at)
    assert line_stations(stored, staff={})[line.id].station_id == stations.bar


def test_a_move_by_a_person_without_pos_kitchen_is_stored_and_flagged(
    rig: Rig, stations: Stations
) -> None:
    tablet = rig.device()
    support = rig.person("support")
    waiter = rig.person("cashier")
    order = _sent(rig, tablet, waiter, stations)
    move = _move(
        tablet, support, on(DAY, 13) + dt.timedelta(minutes=8), order.lines[0].id,
        stations.kitchen, str(stations.bar),
    )  # fmt: skip
    order = edited(order, events=[*order.events, move])

    _, answer = pushed(rig, tablet, [order])

    (result,) = answer.results
    assert result.outcome is PushOutcome.applied, result
    assert p.SyncFlag.permission_missing in result.flags, result
    stored = rig.stored(order.id)
    assert stored is not None
    assert any(e.id == move.id for e in stored.events)


@pytest.mark.parametrize("target", ["elsewhere", "unknown", "upper"])
def test_a_move_to_a_station_not_of_this_location_is_stored_and_flagged(
    rig: Rig, stations: Stations, target: str
) -> None:
    tablet = rig.device()
    cook = rig.person("kitchen")
    waiter = rig.person("cashier")
    to = {
        "elsewhere": str(stations.elsewhere),
        "unknown": str(uuid4()),
        "upper": str(stations.bar).upper(),
    }[target]
    order = _sent(rig, tablet, waiter, stations)
    move = _move(
        tablet, cook, on(DAY, 13) + dt.timedelta(minutes=8), order.lines[0].id,
        stations.kitchen, to,
    )  # fmt: skip
    order = edited(order, events=[*order.events, move])

    _, answer = pushed(rig, tablet, [order])

    (result,) = answer.results
    assert result.outcome is PushOutcome.applied, result
    assert p.SyncFlag.sync_conflict in result.flags, result
    stored = rig.stored(order.id)
    assert stored is not None
    assert any(e.id == move.id for e in stored.events)


def test_a_move_whose_station_was_archived_later_holds_nothing(
    rig: Rig, stations: Stations
) -> None:
    """Security review round 1: the order flags are worked out again on every push, so a move to
    a station archived since (the payment pushed later) must not hold the order."""
    tablet = rig.device()
    cook = rig.person("kitchen")
    waiter = rig.person("cashier")
    order = _sent(rig, tablet, waiter, stations)
    move = _move(
        tablet, cook, on(DAY, 13) + dt.timedelta(minutes=8), order.lines[0].id,
        stations.kitchen, str(stations.archived),
    )  # fmt: skip
    order = edited(order, events=[*order.events, move])

    _, answer = pushed(rig, tablet, [order])

    (result,) = answer.results
    assert result.outcome is PushOutcome.applied, result
    assert p.SyncFlag.sync_conflict not in result.flags, result


def test_the_push_reads_every_station_of_the_devices_location_only(
    rig: Rig, stations: Stations
) -> None:
    here, there = rig.device(), rig.device(rig.there)
    read = {
        device: {
            r[0]
            for r in rig.conn.execute(
                "select station_id from app.pos_push_stations(%s)", (device,)
            ).fetchall()
        }
        for device in (here, there)
    }
    rig.conn.rollback()
    assert {stations.kitchen, stations.bar, stations.archived} <= read[here]
    assert stations.elsewhere not in read[here]
    assert stations.elsewhere in read[there]
    assert not ({stations.kitchen, stations.bar, stations.archived} & read[there])


@pytest.mark.parametrize("first", ["a", "b"])
def test_a_move_and_a_stale_listo_end_the_same_in_either_order(
    rig: Rig, stations: Stations, first: str
) -> None:
    a, b = rig.device(), rig.device()
    cook = rig.person("kitchen")
    waiter = rig.person("cashier")
    base = _sent(rig, a, waiter, stations)
    rig.sent_on_order_day = True
    try:
        _, answer = pushed(rig, a, [base])
    finally:
        rig.sent_on_order_day = False
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    line = base.lines[0].id
    moved_at = on(DAY, 13) + dt.timedelta(minutes=8)
    # A's cook moves the beer to Barra; B's Cocina, not synced yet, marks it Listo after.
    move_a = _move(a, cook, moved_at, line, stations.kitchen, str(stations.bar))
    ready_b = _ready(b, cook, moved_at + dt.timedelta(minutes=1), stations.kitchen, line)
    from_a = edited(base, events=[*base.events, move_a], updated_at=moved_at)
    from_b = edited(base, events=[*base.events, ready_b], updated_at=ready_b.at)
    arrivals = [(a, from_a), (b, from_b)] if first == "a" else [(b, from_b), (a, from_a)]

    rig.sent_on_order_day = True
    try:
        for tablet, document in arrivals:
            _, answer = pushed(rig, tablet, [document])
            assert answer.results[0].outcome in {PushOutcome.applied, PushOutcome.merged}
            assert p.SyncFlag.sync_conflict not in answer.results[0].flags
    finally:
        rig.sent_on_order_day = False

    stored = rig.stored(base.id)
    assert stored is not None
    kinds = [e.kind for e in stored.events]
    assert kinds.count(p.OrderEventKind.kitchen_moved) == 1
    assert kinds.count(p.OrderEventKind.kitchen_ready) == 1
    # The beer is at Barra, and Cocina's stale Listo does not mark it ready there.
    assert line_stations(stored, staff={})[line].station_id == stations.bar
    assert kitchen_ready_lines(stored, staff={}) == frozenset()
