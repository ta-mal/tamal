"""TM-850: an order on a table of another location is stored and held `sync_conflict`, never
refused (contract 5, rule 1); a table of the location, archived or not, raises nothing; the
person it is handed to needs `pos.sell`. Against the local database through the real push."""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import Rig

from tamal_contracts import pos as p

pytestmark = pytest.mark.db


@pytest.fixture
def tables(rig: Rig) -> Iterator[dict[str, UUID]]:
    """A table here (active), one here archived, one at the other location: this test's own."""
    ids = {"here": uuid4(), "archived": uuid4(), "there": uuid4()}
    areas = {"here": uuid4(), "there": uuid4()}
    places = {"here": rig.here, "there": rig.there}
    for key, area in areas.items():
        rig.conn.execute(
            "insert into public.dining_area (id, tenant_id, location_id, name)"
            " values (%s, %s, %s, 'TM-850')",
            (area, rig.tenant, places[key]),
        )
    for key, label, active in (("here", "T850a", True), ("archived", "T850b", False)):
        rig.conn.execute(
            "insert into public.dining_table"
            " (id, tenant_id, location_id, area_id, label, is_active)"
            " values (%s, %s, %s, %s, %s, %s)",
            (ids[key], rig.tenant, rig.here, areas["here"], label, active),
        )
    rig.conn.execute(
        "insert into public.dining_table (id, tenant_id, location_id, area_id, label)"
        " values (%s, %s, %s, %s, 'T850c')",
        (ids["there"], rig.tenant, rig.there, areas["there"]),
    )
    rig.conn.commit()
    yield ids
    rig.conn.rollback()
    rig.conn.execute("delete from public.dining_table where id = any(%s)", (list(ids.values()),))
    rig.conn.execute("delete from public.dining_area where id = any(%s)", (list(areas.values()),))
    rig.conn.commit()


def _flags(rig: Rig, **header: Any) -> list[p.SyncFlag]:
    device = rig.device()
    waiter = rig.person("waiter")
    rig.prove = True
    order = rig.order(device, waiter, **header)
    answer = rig.push(device, orders=[order])
    assert answer.results[0].outcome.value == "applied"
    assert rig.stored(order.id) is not None
    return answer.results[0].flags


def test_a_table_of_the_location_raises_nothing(rig: Rig, tables: dict[str, UUID]) -> None:
    flags = _flags(rig, table_id=tables["here"], table_label="T850a")
    assert p.SyncFlag.sync_conflict not in flags


def test_an_archived_table_of_the_location_raises_nothing(
    rig: Rig, tables: dict[str, UUID]
) -> None:
    flags = _flags(rig, table_id=tables["archived"], table_label="T850b")
    assert p.SyncFlag.sync_conflict not in flags


def test_a_table_of_another_location_is_stored_and_flagged(
    rig: Rig, tables: dict[str, UUID]
) -> None:
    flags = _flags(rig, table_id=tables["there"], table_label="T850c")
    assert p.SyncFlag.sync_conflict in flags


def test_a_table_nobody_has_is_stored_and_flagged(rig: Rig, tables: dict[str, UUID]) -> None:
    assert p.SyncFlag.sync_conflict in _flags(rig, table_id=uuid4(), table_label="9")
