"""TM-1830 (proposed, recommended default, waiter loop r52): a table whose bill was joined into
another table's stays taken while that bill is open, also through a chain of joins. A tablet that
had not heard of the join and opened an order on it afterwards is stored, never refused, and
flagged `sync_conflict`; an order opened well before the join, and one on the holding bill's own
table, are not. Against the local database through the real push (`app.pos_push_context` answers
the joined tables as `tamal_pos_core.joined_table` reads them)."""

import datetime as dt
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at

from tamal_contracts import pos as p
from tamal_pos_core.joined_table import joined_tables_of

pytestmark = pytest.mark.db


@dataclass
class Floor:
    five: UUID
    six: UUID
    seven: UUID
    host: p.Order
    joined: p.Order
    chained: p.Order


@pytest.fixture
def floor(rig: Rig) -> Iterator[Floor]:
    """Mesas 5, 6 and 7 of this test: 7's bill joined into 6's (at 5), 6's into 5's (at 10)."""
    five, six, seven, area = uuid4(), uuid4(), uuid4(), uuid4()
    rig.conn.execute(
        "insert into public.dining_area (id, tenant_id, location_id, name)"
        " values (%s, %s, %s, 'TM-1830')",
        (area, rig.tenant, rig.here),
    )
    for table, label in ((five, "T1830a"), (six, "T1830b"), (seven, "T1830c")):
        rig.conn.execute(
            "insert into public.dining_table (id, tenant_id, location_id, area_id, label)"
            " values (%s, %s, %s, %s, %s)",
            (table, rig.tenant, rig.here, area, label),
        )
    rig.conn.commit()
    device = rig.device()
    waiter = rig.person("waiter")
    rig.prove = True
    host = rig.order(device, waiter, table_id=five, table_label="T1830a")
    joined = rig.order(
        device,
        waiter,
        table_id=six,
        table_label="T1830b",
        status=p.OrderStatus.cancelled,
        cancelled_at=at(10),
        merged_into_order_id=host.id,
        t=10,
    )
    chained = rig.order(
        device,
        waiter,
        table_id=seven,
        table_label="T1830c",
        status=p.OrderStatus.cancelled,
        cancelled_at=at(5),
        merged_into_order_id=joined.id,
        t=5,
    )
    rig.push(device, orders=[host, joined, chained])
    yield Floor(five, six, seven, host, joined, chained)
    rig.conn.rollback()
    rig.conn.execute("delete from public.dining_table where id = any(%s)", ([five, six, seven],))
    rig.conn.execute("delete from public.dining_area where id = %s", (area,))
    rig.conn.commit()


def _flags(rig: Rig, **header: Any) -> list[p.SyncFlag]:
    device = rig.device()
    waiter = rig.person("waiter")
    order = rig.order(device, waiter, **header)
    answer = rig.push(device, orders=[order])
    assert answer.results[0].outcome.value == "applied"
    assert rig.stored(order.id) is not None
    return answer.results[0].flags


def test_the_push_context_answers_the_joined_tables_as_the_core_reads_them(
    rig: Rig, floor: Floor
) -> None:
    device = rig.devices[0]
    rows = rig.conn.execute(
        "select id, value from app.pos_push_context(%s, '{}'::uuid[], null, null)"
        " where kind = 'joined_table' order by id",
        (device,),
    ).fetchall()
    holders = {r[0]: r[1].split(" ")[0] for r in rows}
    assert holders == {floor.six: str(floor.host.id), floor.seven: str(floor.host.id)}
    # the same answer the pure rule gives from the stored orders
    stored = [rig.stored(o.id) for o in (floor.host, floor.joined, floor.chained)]
    mine = [o for o in stored if o is not None]
    got = joined_tables_of(mine)
    assert set(got) == {floor.six, floor.seven}
    # holder and instant, exactly as the SQL gives them
    assert {
        r[0]: (UUID(r[1].split(" ")[0]), dt.datetime.fromisoformat(r[1].split(" ")[1]))
        for r in rows
    } == got


def test_an_order_opened_on_the_joined_table_after_the_join_is_stored_and_flagged(
    rig: Rig, floor: Floor
) -> None:
    rig.prove = True
    flags = _flags(rig, table_id=floor.six, table_label="T1830b", opened_at=at(20), t=20)
    assert p.SyncFlag.sync_conflict in flags


def test_a_table_taken_in_through_a_chain_of_joins_is_held_too(rig: Rig, floor: Floor) -> None:
    rig.prove = True
    flags = _flags(rig, table_id=floor.seven, table_label="T1830c", opened_at=at(20), t=20)
    assert p.SyncFlag.sync_conflict in flags


def test_an_order_opened_well_before_the_join_or_on_the_holding_table_is_not(
    rig: Rig, floor: Floor
) -> None:
    rig.prove = True
    before = _flags(rig, table_id=floor.six, table_label="T1830b", opened_at=at(-30), t=-30)
    assert p.SyncFlag.sync_conflict not in before
    holding = _flags(rig, table_id=floor.five, table_label="T1830a", opened_at=at(20), t=20)
    assert p.SyncFlag.sync_conflict not in holding
