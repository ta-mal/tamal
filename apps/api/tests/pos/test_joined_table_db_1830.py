"""TM-1830 (proposed, recommended default, waiter loop r52): a table whose bill was joined into
another table's stays taken while that bill is open. A tablet that had not heard of the join and
opened an order on it afterwards is stored, never refused, and flagged `sync_conflict`; an order
opened before the join, and one on the holding bill's own table, are not. Against the local
database through the real push (`app.pos_push_context` answers the joined tables)."""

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
    host: p.Order
    joined: p.Order


@pytest.fixture
def floor(rig: Rig) -> Iterator[Floor]:
    """Mesa 5 and Mesa 6 of this test, Mesa 6's bill joined into Mesa 5's (both pushed)."""
    five, six, area = uuid4(), uuid4(), uuid4()
    rig.conn.execute(
        "insert into public.dining_area (id, tenant_id, location_id, name)"
        " values (%s, %s, %s, 'TM-1830')",
        (area, rig.tenant, rig.here),
    )
    for table, label in ((five, "T1830a"), (six, "T1830b")):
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
    rig.push(device, orders=[host, joined])
    yield Floor(five, six, host, joined)
    rig.conn.rollback()
    rig.conn.execute("delete from public.dining_table where id = any(%s)", ([five, six],))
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


def test_the_push_context_answers_the_joined_table_as_the_core_reads_it(
    rig: Rig, floor: Floor
) -> None:
    device = rig.devices[0]
    rows = rig.conn.execute(
        "select id, value from app.pos_push_context(%s, '{}'::uuid[], null, null)"
        " where kind = 'joined_table'",
        (device,),
    ).fetchall()
    assert [(r[0], r[1].split(" ")[0]) for r in rows] == [(floor.six, str(floor.host.id))]
    # the same answer the pure rule gives from the stored orders
    mine = [o for o in (rig.stored(floor.host.id), rig.stored(floor.joined.id)) if o is not None]
    assert list(joined_tables_of(mine)) == [floor.six]


def test_an_order_opened_on_the_joined_table_after_the_join_is_stored_and_flagged(
    rig: Rig, floor: Floor
) -> None:
    rig.prove = True
    flags = _flags(rig, table_id=floor.six, table_label="T1830b", opened_at=at(20), t=20)
    assert p.SyncFlag.sync_conflict in flags


def test_an_order_opened_before_the_join_or_on_the_holding_table_is_not(
    rig: Rig, floor: Floor
) -> None:
    rig.prove = True
    before = _flags(rig, table_id=floor.six, table_label="T1830b", opened_at=at(5), t=5)
    assert p.SyncFlag.sync_conflict not in before
    holding = _flags(rig, table_id=floor.five, table_label="T1830a", opened_at=at(20), t=20)
    assert p.SyncFlag.sync_conflict not in holding
