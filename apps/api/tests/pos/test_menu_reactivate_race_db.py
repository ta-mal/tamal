"""#559: an archived menu item turned back on never ends up active under an archived category,
modifier group or station, even when someone archives that category, group or station at the same
moment; and an item routed to a station being archived waits for the archive. Proven on two real
connections, as #554's cases in test_menu_archive_race_db.py (whose helpers this file reuses): A's
write is held open, B runs on another connection, A commits once B visibly waits for a lock.

- The archive first: the reactivation waits for it and is refused (22023, the route's 422, with the
  field to fix), as when the archive committed before it began. Before #559 nothing was checked.
- The reactivation first: the archive waits for it and is refused (23001, the route's 409), as when
  the reactivation committed first. Before #559 the archive did not see the uncommitted item.
- A station archive first, then an active item routed to the station: the route waits and is
  refused (22023 `station_id`). Before #559 it read the station's flag without a lock.

Commits throwaway rows in the seed's restaurant (#554's `Scratch` plus a station) and removes them
at the end.
"""

import json
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from pairing_rig import CENTRO, TENANT
from test_menu_archive_race_db import (
    ARCHIVE_CATEGORY,
    ARCHIVE_GROUP,
    IN_USE,
    REFUSED,
    Conn,
    Scratch,
    archive,
    as_owner,
    b_behind_a,
    is_active,
    one,
)

pytestmark = pytest.mark.db

ARCHIVE_STATION = {
    "patch": "select outcome from app.update_prep_station(%s, '{\"is_active\": false}', null)",
    "delete": "select changed from app.archive_prep_station(%s)",
}
ARCHIVE = {"category": ARCHIVE_CATEGORY, "group": ARCHIVE_GROUP, "station": ARCHIVE_STATION}
TABLE = {"category": "menu_category", "group": "modifier_group", "station": "prep_station"}
FIELD = {"category": "category_id", "group": "modifier_group_ids", "station": "station_id"}
ACTIVE_UNDER_ARCHIVED = {
    "category": """select count(*) from public.menu_item i
                   join public.menu_category t on t.tenant_id = i.tenant_id and t.id = i.category_id
                   where t.id = %s and not t.is_active and i.is_active""",
    "group": """select count(*) from public.menu_item_modifier_group l
                join public.modifier_group t on t.tenant_id = l.tenant_id and t.id = l.group_id
                join public.menu_item i on i.tenant_id = l.tenant_id and i.id = l.menu_item_id
                where t.id = %s and not t.is_active and i.is_active""",
    "station": """select count(*) from public.menu_item_location l
                  join public.prep_station t on t.tenant_id = l.tenant_id and t.id = l.station_id
                  join public.menu_item i on i.tenant_id = l.tenant_id and i.id = l.menu_item_id
                  where t.id = %s and not t.is_active and i.is_active""",
}


class Parked(Scratch):
    """#554's scratch rows plus a Centro station. Its `item` is archived, still in the first
    category, linked to the group and routed to the station at Centro, as an archive leaves an
    item: so the category, the group and the station are each free to archive."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self.station = uuid4()

    def make(self) -> None:
        super().make()
        with psycopg.connect(self.url, autocommit=True) as a:
            a.execute("set session_replication_role = replica")
            a.execute(
                """insert into public.prep_station (id, tenant_id, location_id, name)
                   values (%s, %s, %s, %s)""",
                (self.station, TENANT, CENTRO, f"Prueba #559 {self.station}"),
            )
            a.execute("update public.menu_item set is_active = false where id = %s", (self.item,))
            a.execute(
                """insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id)
                   values (%s, %s, %s)""",
                (TENANT, self.item, self.group),
            )
            a.execute(
                """insert into public.menu_item_location
                     (tenant_id, location_id, menu_item_id, station_id)
                   values (%s, %s, %s, %s)""",
                (TENANT, CENTRO, self.item, self.station),
            )

    def target(self, kind: str) -> UUID:
        return {"category": self.category, "group": self.group, "station": self.station}[kind]

    def cleanup(self) -> None:
        try:
            super().cleanup()  # the items' station rows go first
        finally:
            with psycopg.connect(self.url, autocommit=True) as a:
                a.execute("set session_replication_role = replica")
                for table in ("audit_log", "sync_change"):
                    a.execute(
                        f"delete from public.{table} where tenant_id = %s and entity_id = %s",
                        (TENANT, self.station),
                    )
                a.execute("delete from public.prep_station where id = %s", (self.station,))


@pytest.fixture
def parked(db_url: str) -> Iterator[Parked]:
    s = Parked(db_url)
    try:
        s.make()  # inside the try: a half-made scratch is still removed
        yield s
    finally:
        s.cleanup()


def reactivate(s: Parked) -> Callable[[Conn], Any]:
    def step(c: Conn) -> Any:
        as_owner(c)
        return one(
            c,
            "select outcome from app.update_menu_item(%s, '{\"is_active\": true}', null, null)",
            (s.item,),
        )

    return step


def route_to_station(s: Parked) -> Callable[[Conn], Any]:
    """The active `mover` (a Centro item), routed to the station at Centro."""

    def step(c: Conn) -> Any:
        as_owner(c)
        body = {"station_id": str(s.station)}
        return one(
            c,
            "select outcome from app.update_menu_item(%s, %s::jsonb, %s, null)",
            (s.mover, json.dumps(body), CENTRO),
        )

    return step


def active_under_archived(url: str, kind: str, target: UUID) -> int:
    with psycopg.connect(url) as c:
        return int(one(c, ACTIVE_UNDER_ARCHIVED[kind], (target,)))


KINDS = ["category", "group", "station"]


@pytest.mark.parametrize("how", ["patch", "delete"])
@pytest.mark.parametrize("kind", KINDS)
def test_a_reactivation_waits_for_an_archive_of_its_parent_and_is_refused(
    db_url: str, parked: Parked, kind: str, how: str
) -> None:
    target = parked.target(kind)
    archived, err = b_behind_a(db_url, archive(ARCHIVE[kind][how], target), reactivate(parked))
    assert archived in ("changed", True), archived
    assert isinstance(err, psycopg.Error), err
    assert err.sqlstate == REFUSED, err
    assert err.diag.message_detail == FIELD[kind]
    assert not is_active(db_url, TABLE[kind], target)
    assert not is_active(db_url, "menu_item", parked.item)
    assert active_under_archived(db_url, kind, target) == 0


@pytest.mark.parametrize("how", ["patch", "delete"])
@pytest.mark.parametrize("kind", KINDS)
def test_an_archive_waits_for_a_reactivation_under_it_and_is_refused(
    db_url: str, parked: Parked, kind: str, how: str
) -> None:
    target = parked.target(kind)
    outcome, err = b_behind_a(db_url, reactivate(parked), archive(ARCHIVE[kind][how], target))
    assert outcome == "changed", outcome
    assert isinstance(err, psycopg.Error), err
    assert err.sqlstate == IN_USE, err
    assert is_active(db_url, TABLE[kind], target)
    assert is_active(db_url, "menu_item", parked.item)


@pytest.mark.parametrize("how", ["patch", "delete"])
def test_an_item_routed_to_a_station_being_archived_waits_and_is_refused(
    db_url: str, parked: Parked, how: str
) -> None:
    archived, err = b_behind_a(
        db_url, archive(ARCHIVE_STATION[how], parked.station), route_to_station(parked)
    )
    assert archived in ("changed", True), archived
    assert isinstance(err, psycopg.Error), err
    assert err.sqlstate == REFUSED, err
    assert err.diag.message_detail == "station_id"
    assert not is_active(db_url, "prep_station", parked.station)
    assert active_under_archived(db_url, "station", parked.station) == 0
