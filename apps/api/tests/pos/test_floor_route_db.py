"""TM-156: the back office reads and changes the floor areas, tables and prep stations on the real
API (`/v1/floor/areas`, `/v1/floor/tables`, `/v1/stations`, contract v0.22), against the database.

The seed restaurant's areas, tables and stations come out of the API. The owner makes one of each (a
key replays the answer, one audit row each, the devices' next pull holds them); a PATCH bumps the
version, the same values again change nothing; a label is unique among the active tables of a
location; a table moves only to an area of its own location. An area with active tables, a table
with an open order and a station active items are routed to are `409` (by DELETE and by `is_active:
false`) and change nothing. A manager of one location writes that location and gets `404` for the
other; another tenant's rows are `404` and stay as they were.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from menu_rig import Menu, error, menu_rig
from pairing_rig import CENTRO, MANAGER, OWNER, POLANCO, TENANT

pytestmark = pytest.mark.db

AREAS, TABLES, STATIONS = "/v1/floor/areas", "/v1/floor/tables", "/v1/stations"
SEED_AREA = UUID("8fb8130b-887a-5018-8e30-cf11025fd1cc")  # Salón
SEED_TABLE = UUID("7ad4b03f-7f34-5e7d-805a-1142e902c6d4")  # 1
SEED_STATION = UUID("24a944ee-89aa-5bb2-9511-421b2896d74a")  # Cocina


class Floor:
    def __init__(self, m: Menu) -> None:
        self.m = m
        self.run = uuid4().hex[:8]
        self.users: list[UUID] = [OWNER, MANAGER]
        self.ids: list[UUID] = []
        self.orders: list[UUID] = []
        self.tenant2, self.location2 = uuid4(), uuid4()
        self.area2, self.table2, self.station2 = uuid4(), uuid4(), uuid4()
        a = m.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.tenant (id, name) values (%s, %s)",
            (self.tenant2, f"TM-156 {self.run}"),
        )
        a.execute(
            "insert into public.location (id, tenant_id, name, timezone)"
            " values (%s, %s, 'Ajena', 'America/Mexico_City')",
            (self.location2, self.tenant2),
        )
        a.execute(
            "insert into public.dining_area (id, tenant_id, location_id, name)"
            " values (%s, %s, %s, 'Ajena')",
            (self.area2, self.tenant2, self.location2),
        )
        a.execute(
            "insert into public.dining_table (id, tenant_id, location_id, area_id, label)"
            " values (%s, %s, %s, %s, 'A1')",
            (self.table2, self.tenant2, self.location2, self.area2),
        )
        a.execute(
            "insert into public.prep_station (id, tenant_id, location_id, name)"
            " values (%s, %s, %s, 'Ajena')",
            (self.station2, self.tenant2, self.location2),
        )
        a.execute("set session_replication_role = origin")

    def name(self, text: str) -> str:
        return f"{text} {self.run}"

    def label(self, n: str) -> str:
        return f"{self.run[:5]}{n}"

    def create(self, url: str, user: UUID, body: dict[str, Any], key: str | None = None) -> Any:
        headers = {"Idempotency-Key": key} if key else {}
        answer = self.m.qr.api.post(url, json=body, headers={**self.m.qr.bearer(user), **headers})
        if answer.status_code == 201 and UUID(answer.json()["id"]) not in self.ids:
            self.ids.append(UUID(answer.json()["id"]))  # a replayed key answers the same id
        return answer

    def ok(self, url: str, body: dict[str, Any], user: UUID = OWNER) -> dict[str, Any]:
        answer = self.create(url, user, body)
        assert answer.status_code == 201, answer.text
        got: dict[str, Any] = answer.json()
        return got

    def area(self, location: UUID = CENTRO, name: str = "Patio") -> dict[str, Any]:
        return self.ok(AREAS, {"location_id": str(location), "name": self.name(name)})

    def table(self, area: str, n: str, **extra: Any) -> dict[str, Any]:
        return self.ok(TABLES, {"area_id": area, "label": self.label(n), **extra})

    def station(self, location: UUID = CENTRO, name: str = "Plancha") -> dict[str, Any]:
        return self.ok(STATIONS, {"location_id": str(location), "name": self.name(name)})

    def call(self, method: str, url: str, /, *users: UUID, **kw: Any) -> Any:
        return self.m.call(method, url, users[0] if users else OWNER, **kw)

    def audits(self, entity: str) -> list[str]:
        rows = self.m.qr.admin.execute(
            "select action from public.audit_log where tenant_id = %s and entity_id = %s"
            " order by ts, id",
            (TENANT, UUID(entity)),
        ).fetchall()
        return [r[0] for r in rows]

    def held(self, entity: str) -> bool:
        row = self.m.qr.admin.execute(
            "select count(*) from app.pos_sync_members(%s, %s) where entity_id = %s",
            (TENANT, CENTRO, UUID(entity)),
        ).fetchone()
        return bool(row and row[0])

    def open_order(self, table: str, status: str = "open") -> UUID:
        order = uuid4()
        a = self.m.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.pos_order (id, tenant_id, location_id, business_date, folio,"
            " channel, table_id, status, closed_at, opened_at, opened_by, assigned_to, device_id,"
            " client_updated_at, change_seq)"
            " values (%s, %s, %s, current_date, %s, 'dine_in', %s, %s,"
            " case when %s = 'closed' then now() end, now(), %s, %s, %s, now(), 1)",
            (
                order,
                TENANT,
                CENTRO,
                self.run,
                UUID(table),
                status,
                status,
                uuid4(),
                uuid4(),
                uuid4(),
            ),
        )
        a.execute("set session_replication_role = origin")
        self.orders.append(order)
        return order

    def route(self, station: str) -> None:
        """An active menu item routed to the station."""
        a = self.m.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute(
            "insert into public.menu_item_location"
            " (tenant_id, location_id, menu_item_id, station_id) values (%s, %s, %s, %s)",
            (TENANT, CENTRO, self.m.fish, UUID(station)),
        )
        a.execute("set session_replication_role = origin")

    def unroute(self) -> None:
        a = self.m.qr.admin
        a.execute("delete from public.menu_item_location where menu_item_id = %s", (self.m.fish,))

    def cleanup(self) -> None:
        a = self.m.qr.admin
        a.execute("set session_replication_role = replica")
        a.execute("delete from public.menu_item_location where menu_item_id = %s", (self.m.fish,))
        a.execute("delete from public.pos_order where id = any(%s)", (self.orders,))
        a.execute("delete from public.api_idempotency_key where user_id = any(%s)", (self.users,))
        ours = [*self.ids, self.area2, self.table2, self.station2]
        a.execute("delete from public.audit_log where entity_id = any(%s)", (ours,))
        a.execute("delete from public.sync_change where entity_id = any(%s)", (ours,))
        for table in ("dining_table", "dining_area", "prep_station"):
            a.execute(f"delete from public.{table} where id = any(%s)", (ours,))
        a.execute("delete from public.location where id = %s", (self.location2,))
        a.execute("delete from public.tenant where id = %s", (self.tenant2,))
        a.execute("set session_replication_role = origin")


@pytest.fixture
def m(db_url: str) -> Iterator[Menu]:
    with menu_rig(db_url) as made:
        yield made


@pytest.fixture
def f(m: Menu) -> Iterator[Floor]:
    made = Floor(m)
    try:
        yield made
    finally:
        made.cleanup()  # FKs are off in cleanup (replica mode): the order is free


def _all(f: Floor, url: str, query: str = "") -> set[str]:
    found: set[str] = set()
    cursor = ""
    while True:
        body = f.call("GET", f"{url}?limit=200{query}{cursor}").json()
        found |= {x["id"] for x in body["items"]}
        if body["next_cursor"] is None:
            return found
        cursor = f"&cursor={body['next_cursor']}"


def test_the_seed_restaurants_floor_and_stations_come_out_of_the_api(f: Floor) -> None:
    area = f.call("GET", f"{AREAS}/{SEED_AREA}").json()
    assert (area["name"], area["location_id"], area["is_active"]) == ("Salón", str(CENTRO), True)
    table = f.call("GET", f"{TABLES}/{SEED_TABLE}").json()
    assert (table["label"], table["area_id"], table["seats"]) == ("1", str(SEED_AREA), 4)
    station = f.call("GET", f"{STATIONS}/{SEED_STATION}").json()
    assert (station["name"], station["kind"]) == ("Cocina", "kitchen")
    assert str(SEED_AREA) in _all(f, AREAS)
    assert str(SEED_TABLE) in _all(f, TABLES)
    assert str(SEED_STATION) in _all(f, STATIONS)
    for user in (MANAGER, f.m.qr.cashier()):
        assert f.call("GET", f"{TABLES}/{SEED_TABLE}", user).status_code == 200


def test_the_owner_makes_an_area_a_table_and_a_station_and_the_devices_get_them(f: Floor) -> None:
    key = f"area-{uuid4()}"
    body = {"location_id": str(CENTRO), "name": f.name("Jardín"), "sort_order": 7}
    first = f.create(AREAS, OWNER, body, key)
    assert first.status_code == 201, first.text
    again = f.create(AREAS, OWNER, body, key)
    assert again.json() == first.json() and len(f.ids) == 1, "the key replays the answer"
    area = first.json()
    assert (area["sort_order"], area["version"], area["is_active"]) == (7, 1, True)
    table = f.table(area["id"], "1", seats=6)
    assert (table["seats"], table["area_id"], table["version"]) == (6, area["id"], 1)
    station = f.station()
    assert station["kind"] == "kitchen" and station["location_id"] == str(CENTRO)
    bar = f.ok(STATIONS, {"location_id": str(POLANCO), "name": f.name("Barra"), "kind": "bar"})
    assert bar["kind"] == "bar"
    for made, action in (
        (area, "dining_area"),
        (table, "dining_table"),
        (station, "prep_station"),
    ):
        assert f.audits(made["id"]) == [f"{action}.created"]
        assert f.held(made["id"]), "in the devices' next pull"
    assert f.call("GET", f"{TABLES}/{table['id']}").json() == table
    assert {area["id"]} <= _all(f, AREAS) and {table["id"]} <= _all(f, TABLES)

    r = f.call("PATCH", f"{AREAS}/{area['id']}", json={"name": f.name("Jardín 2"), "version": 1})
    assert r.status_code == 200 and (r.json()["version"], r.json()["sort_order"]) == (2, 7)
    same = f.call("PATCH", f"{AREAS}/{area['id']}", json={"name": f.name("Jardín 2")})
    assert (same.status_code, same.json()["version"]) == (200, 2), "same values: no change"
    assert f.audits(area["id"]) == ["dining_area.created", "dining_area.updated"]
    stale = f.call("PATCH", f"{AREAS}/{area['id']}", json={"name": "Otro", "version": 1})
    assert error(stale)[:2] == (409, "version_conflict")

    r = f.call("PATCH", f"{TABLES}/{table['id']}", json={"seats": None, "sort_order": 3})
    assert (r.json()["seats"], r.json()["sort_order"], r.json()["version"]) == (None, 3, 2)
    r = f.call("PATCH", f"{STATIONS}/{station['id']}", json={"kind": "other"})
    assert (r.json()["kind"], r.json()["version"]) == ("other", 2)
    assert f.audits(station["id"]) == ["prep_station.created", "prep_station.updated"]
    for url, bad in (
        (AREAS, {"name": None}),
        (TABLES, {"label": None}),
        (TABLES, {"area_id": None}),
        (STATIONS, {"kind": None}),
        (STATIONS, {"is_active": None}),
    ):
        made = {AREAS: area, TABLES: table, STATIONS: station}[url]
        r = f.call("PATCH", f"{url}/{made['id']}", json=bad)
        assert error(r)[:2] == (422, "validation_error"), bad
    bad_bodies: tuple[tuple[str, dict[str, Any]], ...] = (
        (AREAS, {"location_id": str(CENTRO), "name": "  "}),
        (TABLES, {"area_id": area["id"], "label": "x" * 21}),
        (TABLES, {"area_id": area["id"], "label": "9", "seats": 0}),
    )
    for url, body in bad_bodies:
        assert f.create(url, OWNER, body).status_code == 422, body


def test_a_table_label_is_unique_among_the_active_tables_of_a_location(f: Floor) -> None:
    salon, terrace = f.area(name="Salón"), f.area(name="Terraza")
    first = f.table(salon["id"], "1")
    taken = f.create(TABLES, OWNER, {"area_id": terrace["id"], "label": f.label("1")})
    assert error(taken)[:2] == (409, "conflict"), "another area of the same location"
    assert taken.json()["error"]["message_es"]
    other = f.table(terrace["id"], "2")
    clash = f.call("PATCH", f"{TABLES}/{other['id']}", json={"label": f.label("1")})
    assert error(clash)[:2] == (409, "conflict")
    assert f.call("GET", f"{TABLES}/{other['id']}").json()["label"] == f.label("2")
    # the same label at another location is fine; an archived table frees its label
    elsewhere = f.area(POLANCO, "Polanco")
    assert f.table(elsewhere["id"], "1")["label"] == f.label("1")
    assert f.call("DELETE", f"{TABLES}/{first['id']}").status_code == 204
    again = f.table(salon["id"], "1")
    back = f.call("PATCH", f"{TABLES}/{first['id']}", json={"is_active": True})
    assert error(back)[:2] == (409, "conflict"), "its label is taken again"
    assert f.call("GET", f"{TABLES}/{again['id']}").status_code == 200


def test_a_table_moves_only_to_an_active_area_of_its_own_location(f: Floor) -> None:
    here, there = f.area(name="Aquí"), f.area(name="Allá")
    polanco = f.area(POLANCO, "Polanco")
    table = f.table(here["id"], "1")
    url = f"{TABLES}/{table['id']}"
    moved = f.call("PATCH", url, json={"area_id": there["id"]})
    assert (moved.status_code, moved.json()["area_id"], moved.json()["version"]) == (
        200, there["id"], 2,
    )  # fmt: skip
    for target in (
        polanco["id"],
        str(uuid4()),
        f.area2,
    ):  # another location, unknown, another tenant's
        r = f.call("PATCH", url, json={"area_id": str(target)})
        assert error(r) == (422, "validation_error", ["area_id"]), target
    assert f.call("DELETE", f"{AREAS}/{here['id']}").status_code == 204
    r = f.call("PATCH", url, json={"area_id": here["id"]})
    assert error(r) == (422, "validation_error", ["area_id"]), "an archived area"
    made = f.create(TABLES, OWNER, {"area_id": here["id"], "label": f.label("2")})
    assert error(made)[:2] == (422, "validation_error"), "no new table in an archived area"
    got = f.call("GET", url).json()
    assert (got["area_id"], got["version"]) == (there["id"], 2), "nothing changed"
    assert f.audits(table["id"]) == ["dining_table.created", "dining_table.updated"]


def test_what_is_in_use_is_409_by_delete_and_by_patch_and_nothing_changes(f: Floor) -> None:
    area = f.area()
    table = f.table(area["id"], "1")
    for method, kw in (("DELETE", {}), ("PATCH", {"json": {"is_active": False}})):
        r = f.call(method, f"{AREAS}/{area['id']}", **kw)
        assert error(r)[:2] == (409, "conflict") and r.json()["error"]["message_es"]
    assert f.call("GET", f"{AREAS}/{area['id']}").json()["is_active"] is True
    assert f.audits(area["id"]) == ["dining_area.created"]

    f.open_order(table["id"], "closed")  # a closed bill does not hold the table
    open_order = f.open_order(table["id"])
    f.m.qr.admin.execute("set session_replication_role = replica")
    f.m.qr.admin.execute(
        "update public.pos_order set merged_into_order_id = %s where id = %s",
        (uuid4(), open_order),
    )  # an open order merged into another still shows on the tablet: it holds the table
    f.m.qr.admin.execute("set session_replication_role = origin")
    for method, kw in (("DELETE", {}), ("PATCH", {"json": {"is_active": False}})):
        r = f.call(method, f"{TABLES}/{table['id']}", **kw)
        assert error(r)[:2] == (409, "conflict")
        assert "cuenta abierta" in r.json()["error"]["message_es"]
    assert f.call("GET", f"{TABLES}/{table['id']}").json()["is_active"] is True
    assert f.held(table["id"])
    a = f.m.qr.admin
    a.execute("set session_replication_role = replica")
    a.execute(
        "update public.pos_order set status = 'cancelled', cancelled_at = now() where id = %s",
        (open_order,),
    )
    a.execute("set session_replication_role = origin")
    assert f.call("DELETE", f"{TABLES}/{table['id']}").status_code == 204
    assert f.call("DELETE", f"{TABLES}/{table['id']}").status_code == 204, "again: no change"
    assert f.audits(table["id"]) == ["dining_table.created", "dining_table.archived"]
    assert not f.held(table["id"]), "gone from the snapshot"
    assert f.call("DELETE", f"{AREAS}/{area['id']}").status_code == 204
    assert not f.held(area["id"])

    station = f.station()
    f.route(station["id"])
    for method, kw in (("DELETE", {}), ("PATCH", {"json": {"is_active": False}})):
        r = f.call(method, f"{STATIONS}/{station['id']}", **kw)
        assert error(r)[:2] == (409, "conflict") and r.json()["error"]["message_es"]
    assert f.call("GET", f"{STATIONS}/{station['id']}").json()["is_active"] is True
    f.unroute()
    assert f.call("DELETE", f"{STATIONS}/{station['id']}").status_code == 204
    assert not f.held(station["id"])
    kept = f.call("GET", f"{STATIONS}/{station['id']}?include_inactive=true")
    assert kept.json()["is_active"] is False
    assert station["id"] not in _all(f, STATIONS)
    assert station["id"] in _all(f, STATIONS, "&include_inactive=true")


def test_a_manager_of_one_location_writes_that_location_and_gets_404_for_the_other(
    f: Floor,
) -> None:
    mine = f.create(AREAS, MANAGER, {"location_id": str(CENTRO), "name": f.name("Mía")})
    assert mine.status_code == 201, mine.text
    table = f.ok(TABLES, {"area_id": mine.json()["id"], "label": f.label("1")}, MANAGER)
    station = f.ok(STATIONS, {"location_id": str(CENTRO), "name": f.name("Mía")}, MANAGER)
    assert f.call("PATCH", f"{TABLES}/{table['id']}", MANAGER, json={"seats": 2}).status_code == 200
    assert f.call("DELETE", f"{STATIONS}/{station['id']}", MANAGER).status_code == 204

    polanco = f.area(POLANCO, "Polanco")
    polanco_table = f.table(polanco["id"], "9")
    polanco_station = f.station(POLANCO, "Polanco")
    created = (
        (AREAS, {"location_id": str(POLANCO), "name": f.name("Ajena")}),
        (STATIONS, {"location_id": str(POLANCO), "name": f.name("Ajena")}),
    )
    for url, body in created:
        assert error(f.create(url, MANAGER, body))[:2] == (404, "not_found"), url
    # an area of another location answers as one that does not exist
    hidden = {"area_id": polanco["id"], "label": f.label("8")}
    assert error(f.create(TABLES, MANAGER, hidden)) == (422, "validation_error", ["area_id"])
    ghost = {"area_id": str(uuid4()), "label": f.label("8")}
    assert error(f.create(TABLES, MANAGER, ghost)) == (422, "validation_error", ["area_id"])
    for url, row, change in (
        (AREAS, polanco, {"name": "X"}),
        (TABLES, polanco_table, {"seats": 9}),
        (STATIONS, polanco_station, {"name": "X"}),
    ):
        one = f"{url}/{row['id']}"
        assert error(f.call("PATCH", one, MANAGER, json=change))[:2] == (404, "not_found")
        assert error(f.call("DELETE", one, MANAGER))[:2] == (404, "not_found")
        assert error(f.call("GET", one, MANAGER))[:2] == (404, "not_found")
        assert f.call("GET", one).json() == row, "what is theirs did not change"


def test_another_tenants_or_an_unknown_row_is_404_and_stays_as_it_was(f: Floor) -> None:
    mine_area = f.area()
    rows = (
        (AREAS, f.area2, {"name": "X"}),
        (TABLES, f.table2, {"seats": 1}),
        (STATIONS, f.station2, {"name": "X"}),
        (AREAS, uuid4(), {"name": "X"}),
    )
    for url, theirs, change in rows:
        for method, kw in (("GET", {}), ("PATCH", {"json": change}), ("DELETE", {})):
            r = f.call(method, f"{url}/{theirs}", **kw)
            assert error(r)[:2] == (404, "not_found"), (method, url)
    a = f.m.qr.admin
    assert a.execute(
        "select name from public.dining_area where id = %s", (f.area2,)
    ).fetchone() == ("Ajena",)
    assert a.execute(
        "select label, is_active, version from public.dining_table where id = %s", (f.table2,)
    ).fetchone() == ("A1", True, 1)
    assert a.execute(
        "select is_active, version from public.prep_station where id = %s", (f.station2,)
    ).fetchone() == (True, 1)
    # a body that points at another tenant's location or area
    r = f.create(AREAS, OWNER, {"location_id": str(f.location2), "name": f.name("Robada")})
    assert error(r)[:2] == (404, "not_found")
    r = f.create(STATIONS, OWNER, {"location_id": str(f.location2), "name": f.name("Robada")})
    assert error(r)[:2] == (404, "not_found")
    r = f.create(TABLES, OWNER, {"area_id": str(f.area2), "label": f.label("1")})
    assert error(r)[:2] == (422, "validation_error")
    assert f.call("GET", f"{AREAS}/{mine_area['id']}").json() == mine_area


def test_a_role_without_catalog_write_is_403(f: Floor) -> None:
    cashier = f.m.qr.cashier()
    for url, body in (
        (AREAS, {"location_id": str(CENTRO), "name": "X"}),
        (TABLES, {"area_id": str(SEED_AREA), "label": "99"}),
        (STATIONS, {"location_id": str(CENTRO), "name": "X"}),
    ):
        assert error(f.create(url, cashier, body))[:2] == (403, "forbidden")
    for url, seed in ((AREAS, SEED_AREA), (TABLES, SEED_TABLE), (STATIONS, SEED_STATION)):
        assert error(f.call("DELETE", f"{url}/{seed}", cashier))[:2] == (403, "forbidden")
        assert f.call("GET", f"{url}/{seed}").json()["is_active"] is True
