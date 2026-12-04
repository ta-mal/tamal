"""TM-161: a device that pulls from an old cursor ends with what a fresh snapshot gives.

Real committed transactions against the local database (the catalog triggers run at commit,
which pgTAP cannot show). A "device" here keeps what `read_snapshot_scope` and `read_pull_page`
hand it: for each catalog thing, a digest of the rows its document is made of, taken when the
device received it. If any change were not recorded, or recorded at the wrong location, the
device would keep an old digest (or a thing that left) and differ from a fresh snapshot.

Uses the first two locations of a seeded tenant with two or more, as service_role. The rows a
test writes are removed at the end (their removal is recorded too, which is harmless); the
locations' counters keep the numbers taken (they only go up); the one test that prunes puts the
location's change rows and floor back afterwards.
"""

import os
import threading
import time
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import psycopg
import psycopg.errors
import psycopg.types.json
import pytest

from mermia_api.pos import sync_read
from mermia_api.pos.sync_read import (
    CATALOG_ENTITIES,
    SyncDayBusy,
    encode_cursor,
    read_pull_page,
    read_snapshot_scope,
)

pytestmark = pytest.mark.db

Conn = psycopg.Connection[Any]


# The rows each catalog document is made of, at one location: (table, id) -> digest. A device
# holding an older digest missed a change. A menu item's digest also holds what its document
# takes from the day and from the things it points at: the price in effect today, the recipes in
# effect today (has_recipe), the groups it uses that are held (modifier_group_ids) and whether its
# station is held (station_id), so a device that missed a day or an archived group differs too.
def _row(table: str) -> str:
    return f"select r.id, md5(to_jsonb(r)::text) from public.{table} r where r.id = any(%(ids)s)"


DIGEST = {
    "menu_category": _row("menu_category"),
    "menu_item": """
        select i.id, md5(concat_ws('|', to_jsonb(i)::text,
          (select jsonb_agg(to_jsonb(p) order by p.id)::text from public.menu_item_price p
           where p.menu_item_id = i.id and p.location_id = %(loc)s),
          (select to_jsonb(l)::text from public.menu_item_location l
           where l.menu_item_id = i.id and l.location_id = %(loc)s),
          (select jsonb_agg(to_jsonb(g) order by g.id)::text from public.menu_item_modifier_group g
           where g.menu_item_id = i.id),
          (select jsonb_agg(to_jsonb(r) order by r.id)::text from public.recipe r
           where r.menu_item_id = i.id),
          'price ' || coalesce((select p.id::text from public.menu_item_price p
           where p.menu_item_id = i.id and p.location_id = %(loc)s
             and p.effective_from <= app.business_today(%(loc)s)
             and (p.effective_to is null or p.effective_to >= app.business_today(%(loc)s))
           order by p.effective_from desc, p.id limit 1), '-'),
          'recipes ' || coalesce((select string_agg(r.id::text, ',' order by r.id)
           from public.recipe r where r.menu_item_id = i.id
             and (r.effective_from is null or r.effective_from <= app.business_today(%(loc)s))
             and (r.effective_to is null or r.effective_to >= app.business_today(%(loc)s))), '-'),
          'groups ' || coalesce((select string_agg(g.group_id::text, ',' order by g.group_id)
           from public.menu_item_modifier_group g
           join public.modifier_group mg on mg.id = g.group_id and mg.is_active
           where g.menu_item_id = i.id), '-'),
          'station ' || coalesce((select s.is_active::text from public.menu_item_location l
           join public.prep_station s on s.id = l.station_id
           where l.menu_item_id = i.id and l.location_id = %(loc)s), '-')))
        from public.menu_item i where i.id = any(%(ids)s)""",
    "modifier_group": """
        select g.id, md5(concat_ws('|', to_jsonb(g)::text,
          (select jsonb_agg(to_jsonb(o) order by o.id)::text from public.modifier_option o
           where o.group_id = g.id),
          (select jsonb_agg(to_jsonb(e) order by e.id)::text from public.modifier_option_effect e
           join public.modifier_option o on o.id = e.option_id where o.group_id = g.id)))
        from public.modifier_group g where g.id = any(%(ids)s)""",
    "area": _row("dining_area"),
    "table": _row("dining_table"),
    "station": _row("prep_station"),
    "staff": """
        select s.id, md5(concat_ws('|', to_jsonb(s)::text,
          (select to_jsonb(l)::text from public.staff_location l
           where l.staff_id = s.id and l.location_id = %(loc)s)))
        from public.staff s where s.id = any(%(ids)s)""",
}


def digests(conn: Conn, loc: UUID, entity: str, ids: list[UUID]) -> dict[UUID, str]:
    rows = conn.execute(DIGEST[entity], {"ids": ids, "loc": loc}).fetchall()
    conn.rollback()
    return {row[0]: row[1] for row in rows}


@dataclass
class Device:
    """What a device at one location holds."""

    tenant: UUID
    location: UUID
    cursor: str = ""
    catalog: dict[tuple[str, UUID], str] = field(default_factory=dict)
    open_orders: set[UUID] = field(default_factory=set)
    pages: int = 0
    seen: list[tuple[str, UUID]] = field(default_factory=list)

    def snapshot(self, conn: Conn) -> None:
        scope = read_snapshot_scope(conn, self.tenant, self.location)
        self.cursor = scope.cursor
        self.catalog = {}
        for entity, ids in scope.catalog.items():
            for entity_id, digest in digests(conn, self.location, entity, ids).items():
                self.catalog[(entity, entity_id)] = digest
        self.open_orders = set(scope.documents["open_orders"])

    def pull(self, conn: Conn, limit: int) -> None:
        while True:
            page = read_pull_page(conn, self.tenant, self.location, self.cursor, limit)
            assert not page.reset_required
            self.pages += 1
            for entity in CATALOG_ENTITIES:
                for entity_id, digest in digests(
                    conn, self.location, entity, page.upserts[entity]
                ).items():
                    self.catalog[(entity, entity_id)] = digest
                    self.seen.append((entity, entity_id))
                for entity_id in page.deleted[entity]:
                    self.catalog.pop((entity, entity_id), None)
                    self.seen.append((entity, entity_id))
            for order_id in page.orders:
                self.seen.append(("order", order_id))
                status = conn.execute(
                    "select status::text from public.pos_order where id = %s", (order_id,)
                ).fetchone()
                conn.rollback()
                assert status is not None
                (self.open_orders.add if status[0] == "open" else self.open_orders.discard)(
                    order_id
                )
            self.cursor = page.cursor
            if not page.has_more:
                return


class Scratch:
    """Committed rows of one test, removed at the end in an order the foreign keys accept."""

    ORDER = (
        "pos_check",
        "pos_order",
        "recipe",
        "modifier_option_effect",
        "modifier_option",
        "menu_item_modifier_group",
        "menu_item_location",
        "menu_item_price",
        "menu_item",
        "menu_category",
        "modifier_group",
        "ingredient",
        "dining_table",
        "dining_area",
        "prep_station",
        "staff_location",
        "staff",
    )

    def __init__(self) -> None:
        self.rows: dict[str, list[UUID]] = {t: [] for t in self.ORDER}

    def add(self, conn: Conn, table: str, **values: object) -> UUID:
        values.setdefault("id", uuid4())
        cols = ", ".join(values)
        marks = ", ".join(f"%({c})s" for c in values)
        conn.execute(f"insert into public.{table} ({cols}) values ({marks})", values)
        row_id = values["id"]
        assert isinstance(row_id, UUID)
        self.rows[table].append(row_id)
        return row_id

    def cleanup(self, conn: Conn) -> None:
        conn.rollback()
        for table in self.ORDER:
            if self.rows[table]:
                if table == "menu_category":  # a subcategory first lets go of its parent
                    conn.execute(
                        "update public.menu_category set parent_id = null where id = any(%s)",
                        (self.rows[table],),
                    )
                conn.execute(f"delete from public.{table} where id = any(%s)", (self.rows[table],))
        conn.commit()


@pytest.fixture
def db_url() -> str:
    url = os.environ.get("MERMIA_DB_URL")
    if not url:
        pytest.skip("MERMIA_DB_URL is not set")
    return url


@pytest.fixture
def conn(db_url: str) -> Iterator[Conn]:
    with psycopg.connect(db_url) as c:
        c.execute("set role service_role")
        c.execute("set app.today = '2026-12-03'")  # which prices are in effect
        c.commit()
        yield c


@pytest.fixture
def place(conn: Conn) -> tuple[UUID, UUID, UUID]:
    """A seeded tenant with two of its locations: (tenant, here, there)."""
    rows = conn.execute(
        """select l.tenant_id, l.id from public.location l
           where l.tenant_id = (select tenant_id from public.location
                                group by tenant_id having count(*) >= 2
                                order by tenant_id limit 1)
           order by l.id limit 2"""
    ).fetchall()
    conn.rollback()
    assert len(rows) == 2, "the seed has a tenant with two locations"
    return rows[0][0], rows[0][1], rows[1][1]


@pytest.fixture
def scratch(conn: Conn) -> Iterator[Scratch]:
    s = Scratch()
    try:
        yield s
    finally:
        s.cleanup(conn)


def open_order(scratch: Scratch, conn: Conn, tenant: UUID, loc: UUID, folio: str) -> UUID:
    """An order as a push from another device stores it: a header and its first check."""
    order = scratch.add(
        conn,
        "pos_order",
        tenant_id=tenant,
        location_id=loc,
        business_date="2026-12-03",
        folio=folio,
        channel="dine_in",
        opened_at="2026-12-03T14:00:00-06:00",
        opened_by=uuid4(),
        assigned_to=uuid4(),
        device_id=uuid4(),
        client_updated_at="2026-12-03T14:00:00-06:00",
    )
    scratch.add(conn, "pos_check", tenant_id=tenant, location_id=loc, order_id=order, seq=1)
    return order


@pytest.mark.parametrize("limit", [1, 3, 500])
def test_an_old_cursor_ends_equal_to_a_fresh_snapshot(
    conn: Conn, place: tuple[UUID, UUID, UUID], scratch: Scratch, limit: int
) -> None:
    tenant, here, there = place
    t = {"tenant_id": tenant}
    # what exists before the device's snapshot
    category = scratch.add(conn, "menu_category", **t, name="Prueba sync " + str(uuid4()))
    kept_item = scratch.add(conn, "menu_item", **t, name="Taco prueba", category_id=category)
    scratch.add(
        conn, "menu_item_price", **t, location_id=here, menu_item_id=kept_item,
        price_gross=2800, effective_from="2026-01-01",
    )  # fmt: skip
    group = scratch.add(conn, "modifier_group", **t, name="Salsas prueba")
    option = scratch.add(conn, "modifier_option", **t, group_id=group, name="Verde")
    # each of these changes later through one table only, so a missing record shows
    sold_out = scratch.add(conn, "menu_item", **t, name="Agotado prueba", category_id=category)
    scratch.add(
        conn, "menu_item_price", **t, location_id=here, menu_item_id=sold_out,
        price_gross=2000, effective_from="2026-01-01",
    )  # fmt: skip
    extras = scratch.add(conn, "modifier_group", **t, name="Extras prueba")
    cheese = scratch.add(conn, "modifier_option", **t, group_id=extras, name="Queso")
    lonely = scratch.add(conn, "modifier_group", **t, name="Solo prueba")
    renamed = scratch.add(conn, "staff", **t, display_name="Nombre", pos_role="kitchen")
    plain, linked = (
        scratch.add(conn, "menu_item", **t, name=name, category_id=category)
        for name in ("Renombrar prueba", "Enlazar prueba")
    )
    for item in (plain, linked):
        scratch.add(
            conn, "menu_item_price", **t, location_id=here, menu_item_id=item,
            price_gross=1500, effective_from="2026-01-01",
        )  # fmt: skip
    scratch.add(conn, "staff_location", **t, staff_id=renamed, location_id=here)
    area = scratch.add(conn, "dining_area", **t, location_id=here, name="Terraza prueba")
    gone_area = scratch.add(conn, "dining_area", **t, location_id=here, name="Cerrada prueba")
    station = scratch.add(conn, "prep_station", **t, location_id=here, name="Cocina prueba")
    seats = scratch.add(conn, "dining_table", **t, location_id=here, area_id=area, label="P2")
    leaving = scratch.add(conn, "staff", **t, display_name="Sale", pos_role="waiter")
    link = scratch.add(conn, "staff_location", **t, staff_id=leaving, location_id=here)
    conn.commit()

    device = Device(tenant, here)
    device.snapshot(conn)
    assert device.catalog[("menu_item", kept_item)]
    assert ("staff", leaving) in device.catalog

    # changes, each committed on its own, as the back office, an import or a push would
    new_item = scratch.add(conn, "menu_item", **t, name="Gringa prueba", category_id=category)
    scratch.add(
        conn, "menu_item_price", **t, location_id=here, menu_item_id=new_item,
        price_gross=6500, effective_from="2026-01-01",
    )  # fmt: skip
    scratch.add(conn, "menu_item_modifier_group", **t, menu_item_id=new_item, group_id=group)
    conn.commit()
    scratch.add(
        conn, "menu_item_price", **t, location_id=here, menu_item_id=kept_item,
        price_gross=3000, effective_from="2026-06-01",
    )  # fmt: skip
    conn.commit()
    scratch.add(
        conn, "menu_item_location", **t, location_id=here, menu_item_id=sold_out,
        station_id=station, is_available=False,
    )  # fmt: skip
    conn.commit()
    conn.execute("update public.modifier_option set price_delta = 500 where id = %s", (option,))
    conn.commit()
    ingredient = scratch.add(
        conn, "ingredient", **t, name="Prueba sync " + str(uuid4()), base_unit="g"
    )
    scratch.add(
        conn, "modifier_option_effect", **t, option_id=cheese, ingredient_id=ingredient,
        qty_delta=30,
    )  # fmt: skip
    conn.commit()
    conn.execute("update public.staff set display_name = 'Nombre nuevo' where id = %s", (renamed,))
    conn.execute("update public.prep_station set name = 'Cocina nueva' where id = %s", (station,))
    conn.execute("update public.dining_table set seats = 6 where id = %s", (seats,))
    conn.execute("update public.menu_category set sort_order = 3 where id = %s", (category,))
    conn.execute("update public.modifier_group set max_select = 2 where id = %s", (lonely,))
    conn.execute("update public.menu_item set name = 'Renombrado' where id = %s", (plain,))
    scratch.add(conn, "menu_item_modifier_group", **t, menu_item_id=linked, group_id=extras)
    conn.commit()
    conn.execute("update public.dining_area set is_active = false where id = %s", (gone_area,))
    table = scratch.add(conn, "dining_table", **t, location_id=here, area_id=area, label="P1")
    conn.commit()
    conn.execute("delete from public.dining_table where id = %s", (table,))  # never seen
    conn.commit()
    conn.execute("delete from public.staff_location where id = %s", (link,))
    conn.commit()
    arriving = scratch.add(conn, "staff", **t, display_name="Llega", pos_role="cashier")
    scratch.add(conn, "staff_location", **t, staff_id=arriving, location_id=here)
    conn.commit()
    order = open_order(scratch, conn, tenant, here, "P-0001")  # opened on another device
    conn.commit()
    elsewhere = scratch.add(conn, "dining_area", **t, location_id=there, name="Otra sucursal")
    other_order = open_order(scratch, conn, tenant, there, "Q-0001")
    conn.commit()

    device.pull(conn, limit)

    fresh = Device(tenant, here)
    fresh.snapshot(conn)
    assert device.catalog == fresh.catalog
    assert device.open_orders == fresh.open_orders
    assert order in device.open_orders and other_order not in device.open_orders
    assert ("staff", leaving) not in device.catalog and ("area", gone_area) not in device.catalog
    assert ("area", elsewhere) not in device.catalog
    assert len(device.seen) == len(set(device.seen)), "each thing once per pull"
    if limit == 1:
        assert device.pages == len(device.seen)  # one thing per page, none empty

    # a pull from where the device stands now answers nothing, and keeps the cursor
    page = read_pull_page(conn, tenant, here, device.cursor, 500)
    assert (page.cursor, page.has_more, page.orders) == (device.cursor, False, [])


def test_an_old_cursor_follows_what_its_rows_hang_on(
    conn: Conn, place: tuple[UUID, UUID, UUID], scratch: Scratch
) -> None:
    """Archiving a category (with a category under it) or an area, ending an item's price, or
    giving an item a recipe changes what a device holds through another row than the item's."""
    tenant, here, _ = place
    t = {"tenant_id": tenant}
    kept, top = (
        scratch.add(conn, "menu_category", **t, name=f"Prueba {name} {uuid4()}")
        for name in ("sigue", "archivar")
    )
    sub = scratch.add(conn, "menu_category", **t, name=f"Prueba hija {uuid4()}", parent_id=top)
    in_top, in_sub, with_recipe, price_ends = (
        scratch.add(conn, "menu_item", **t, name=name, category_id=category)
        for name, category in (
            ("En padre prueba", top),
            ("En hija prueba", sub),
            ("Con receta prueba", kept),
            ("Precio acaba prueba", kept),
        )
    )
    for item in (in_top, in_sub, with_recipe, price_ends):
        scratch.add(
            conn, "menu_item_price", **t, location_id=here, menu_item_id=item,
            price_gross=4000, effective_from="2026-01-01",
        )  # fmt: skip
    area = scratch.add(conn, "dining_area", **t, location_id=here, name="Patio prueba")
    table = scratch.add(conn, "dining_table", **t, location_id=here, area_id=area, label="H1")
    # TM-289: an item that uses a group, and one whose ticket prints at a station
    group = scratch.add(conn, "modifier_group", **t, name="Archivar grupo prueba")
    scratch.add(conn, "menu_item_modifier_group", **t, menu_item_id=with_recipe, group_id=group)
    station = scratch.add(conn, "prep_station", **t, location_id=here, name="Archivar estación")
    scratch.add(
        conn, "menu_item_location", **t, location_id=here, menu_item_id=price_ends,
        station_id=station,
    )  # fmt: skip
    conn.commit()

    device = Device(tenant, here)
    device.snapshot(conn)
    held = {("menu_category", sub), ("menu_item", in_sub), ("table", table), ("area", area)}
    assert held | {("menu_item", with_recipe), ("menu_item", price_ends)} <= device.catalog.keys()

    # archiving a group or a station changes the items that point at them (TM-289)
    conn.execute("update public.modifier_group set is_active = false where id = %s", (group,))
    conn.execute("update public.prep_station set is_active = false where id = %s", (station,))
    conn.commit()
    device.pull(conn, 500)
    fresh = Device(tenant, here)
    fresh.snapshot(conn)
    assert device.catalog == fresh.catalog
    assert {("modifier_group", group), ("station", station)}.isdisjoint(device.catalog)
    conn.execute("update public.modifier_group set is_active = true where id = %s", (group,))
    conn.execute("update public.prep_station set is_active = true where id = %s", (station,))
    conn.commit()
    device.pull(conn, 500)
    fresh.snapshot(conn)
    assert device.catalog == fresh.catalog

    conn.execute("update public.menu_category set is_active = false where id = %s", (top,))
    conn.commit()
    conn.execute("update public.dining_area set is_active = false where id = %s", (area,))
    conn.commit()
    conn.execute(
        "update public.menu_item_price set effective_to = '2026-12-02' where menu_item_id = %s",
        (price_ends,),
    )
    conn.commit()
    scratch.add(conn, "recipe", **t, menu_item_id=with_recipe, recipe_version=1, status="confirmed")
    conn.commit()

    device.pull(conn, 500)

    fresh = Device(tenant, here)
    fresh.snapshot(conn)
    assert device.catalog == fresh.catalog
    gone = held | {("menu_category", top), ("menu_item", in_top), ("menu_item", price_ends)}
    assert not gone & device.catalog.keys()
    assert ("menu_item", with_recipe) in device.catalog


def set_day(conn: Conn, day: str) -> None:
    """Every location's business today, for this session (app.business_today)."""
    conn.execute("select set_config('app.today', %s, false)", (day,))
    conn.commit()


@pytest.mark.parametrize("limit", [1, 500])
def test_an_old_cursor_follows_the_day(
    conn: Conn, place: tuple[UUID, UUID, UUID], scratch: Scratch, limit: int
) -> None:
    """TM-287: on the 3rd the owner approves "Pozole 35 -> 42 from the 5th"; an item is sold from
    the 5th, another's price ends on the 4th, and a recipe starts on the 5th. Nothing is written
    on the 5th. Devices that snapshot on the 3rd and pull on the 4th and the 5th end with what a
    fresh snapshot of the 5th gives, at both locations."""
    tenant, here, there = place
    t = {"tenant_id": tenant}
    category = scratch.add(conn, "menu_category", **t, name=f"Prueba días {uuid4()}")
    pozole, starts, ends, recipe_item = (
        scratch.add(conn, "menu_item", **t, name=name, category_id=category)
        for name in ("Pozole prueba", "Desde el 5 prueba", "Hasta el 4 prueba", "Receta prueba")
    )
    for loc, item, price, start, end in (
        (here, pozole, 3500, "2026-01-01", "2026-12-04"),
        (here, pozole, 4200, "2026-12-05", None),
        (here, starts, 3000, "2026-12-05", None),
        (here, ends, 2000, "2026-01-01", "2026-12-04"),
        (here, recipe_item, 2500, "2026-01-01", None),
        (there, recipe_item, 2600, "2026-01-01", None),
    ):
        scratch.add(
            conn, "menu_item_price", **t, location_id=loc, menu_item_id=item,
            price_gross=price, effective_from=start, effective_to=end,
        )  # fmt: skip
    scratch.add(
        conn, "recipe", **t, menu_item_id=recipe_item, recipe_version=1, status="confirmed",
        effective_from="2026-12-05",
    )  # fmt: skip
    conn.commit()

    devices = [Device(tenant, here), Device(tenant, there)]
    for device in devices:
        device.snapshot(conn)
    first = dict(devices[0].catalog)
    assert ("menu_item", starts) not in first and ("menu_item", ends) in first

    set_day(conn, "2026-12-04")
    for device in devices:
        device.pull(conn, limit)
    assert devices[0].catalog == first, "nothing changes on the 4th"

    set_day(conn, "2026-12-05")
    for device in devices:
        device.pull(conn, limit)
        fresh = Device(tenant, device.location)
        fresh.snapshot(conn)
        assert device.catalog == fresh.catalog
    here_now = devices[0].catalog
    assert ("menu_item", starts) in here_now and ("menu_item", ends) not in here_now
    assert here_now[("menu_item", pozole)] != first[("menu_item", pozole)], "the new price"
    assert here_now[("menu_item", recipe_item)] != first[("menu_item", recipe_item)]


def test_an_order_opened_on_device_a_appears_in_device_b_next_pull(
    conn: Conn, place: tuple[UUID, UUID, UUID], scratch: Scratch
) -> None:
    tenant, here, _ = place
    b = Device(tenant, here)
    b.snapshot(conn)
    order = open_order(scratch, conn, tenant, here, "A-0001")
    conn.commit()
    page = read_pull_page(conn, tenant, here, b.cursor, 200)
    assert page.orders == [order]
    assert not page.has_more


def test_a_change_that_commits_during_a_pull_waits_for_the_next_one(
    conn: Conn, db_url: str, place: tuple[UUID, UUID, UUID], scratch: Scratch
) -> None:
    """A writer holds the location's next number, uncommitted. A pull meanwhile neither waits
    nor moves its cursor past that number; after the commit the next pull brings it."""
    tenant, here, _ = place
    device = Device(tenant, here)
    device.snapshot(conn)
    with psycopg.connect(db_url) as writer:
        order = open_order(scratch, writer, tenant, here, "W-0001")
        page = read_pull_page(conn, tenant, here, device.cursor, 200)
        assert (page.cursor, page.orders) == (device.cursor, [])
        writer.commit()
    page = read_pull_page(conn, tenant, here, device.cursor, 200)
    assert page.orders == [order]


@pytest.fixture
def prune_undo(db_url: str, place: tuple[UUID, UUID, UUID]) -> Iterator[None]:
    """Puts the first location's change history and pruned floor back as they were.

    Pruning is permanent (the floor only goes up, rows are deleted), so a test that prunes the
    seeded location saves its rows and floor first and restores them as the database owner, with
    triggers off (the sequence trigger would stamp new numbers).
    """
    tenant, here, _ = place
    with psycopg.connect(db_url) as admin:
        saved = admin.execute(
            "select coalesce(jsonb_agg(to_jsonb(c)), '[]') from public.sync_change c "
            "where c.tenant_id = %s and c.location_id = %s",
            (tenant, here),
        ).fetchone()
        floor = admin.execute(
            "select pruned_through from public.sync_counter where tenant_id = %s "
            "and location_id = %s",
            (tenant, here),
        ).fetchone()
        admin.commit()
        assert saved is not None and floor is not None
        try:
            yield
        finally:
            admin.rollback()
            admin.execute("set session_replication_role = replica")
            admin.execute(
                "delete from public.sync_change where tenant_id = %s and location_id = %s",
                (tenant, here),
            )
            admin.execute(
                "insert into public.sync_change "
                "select * from jsonb_populate_recordset(null::public.sync_change, %s)",
                (psycopg.types.json.Jsonb(saved[0]),),
            )
            admin.execute(
                "update public.sync_counter set pruned_through = %s "
                "where tenant_id = %s and location_id = %s",
                (floor[0], tenant, here),
            )
            admin.commit()


def test_a_cursor_that_cannot_be_trusted_asks_for_a_snapshot(
    conn: Conn, place: tuple[UUID, UUID, UUID], scratch: Scratch, prune_undo: None
) -> None:
    tenant, here, there = place
    snap = read_snapshot_scope(conn, tenant, here)

    for cursor in (
        "",
        "garbage",
        encode_cursor(there, snap.head),
        encode_cursor(here, snap.head + 1000),
    ):
        page = read_pull_page(conn, tenant, here, cursor, 200)
        assert page.reset_required, cursor
        assert (page.cursor, page.has_more, page.orders) == (cursor, False, [])

    # old change rows dropped: a cursor below them must start again, the new one goes on
    scratch.add(conn, "dining_area", tenant_id=tenant, location_id=here, name="Poda prueba")
    conn.commit()
    head = read_snapshot_scope(conn, tenant, here).head
    conn.execute("select app.prune_sync_changes(%s, %s, %s)", (tenant, here, head))
    conn.commit()
    if snap.head < head:
        assert read_pull_page(conn, tenant, here, snap.cursor, 200).reset_required
    fresh = read_snapshot_scope(conn, tenant, here)
    assert not read_pull_page(conn, tenant, here, fresh.cursor, 200).reset_required


def test_the_reads_need_a_connection_with_no_transaction_open(
    conn: Conn, place: tuple[UUID, UUID, UUID]
) -> None:
    tenant, here, _ = place
    conn.execute("select 1")
    with pytest.raises(ValueError, match="no transaction open"):
        read_snapshot_scope(conn, tenant, here)
    conn.rollback()
    with pytest.raises(ValueError, match="limit"):
        read_pull_page(conn, tenant, here, encode_cursor(here, 0), 0)


def _role_conn(db_url: str, **kwargs: Any) -> Conn:
    c = psycopg.connect(db_url, **kwargs)
    c.execute("set role service_role")
    c.execute("set app.today = '2026-12-03'")
    c.commit()
    return c


def _forget_the_day(conn: Conn, tenant: UUID, loc: UUID) -> None:
    """Puts the location back to an earlier recorded day, so the next read records the 3rd."""
    conn.execute("select app.lock_sync(%s, %s)", (tenant, loc))
    conn.execute(
        "update public.sync_counter set dated_through = '2026-12-02' "
        "where tenant_id = %s and location_id = %s",
        (tenant, loc),
    )
    conn.commit()


def test_the_loser_of_the_first_pull_of_the_day_race_reads_at_repeatable_read_too(
    db_url: str, place: tuple[UUID, UUID, UUID]
) -> None:
    """TM-287 F1: a pool whose default isolation is repeatable read must not fail the second
    first-of-day pull with 40001; the record step runs at read committed on its own."""
    tenant, here, _ = place
    with _role_conn(db_url) as setup:
        _forget_the_day(setup, tenant, here)
    winner = _role_conn(db_url)
    loser = _role_conn(db_url, options=r"-c default_transaction_isolation=repeatable\ read")
    try:
        assert loser.execute("show default_transaction_isolation").fetchone() == (
            "repeatable read",
        )
        loser.rollback()
        winner.execute("select app.record_sync_day(%s, %s)", (tenant, here))  # holds the lock
        outcome: list[object] = []

        def pull() -> None:
            try:
                outcome.append(read_pull_page(loser, tenant, here, encode_cursor(here, 0), 5))
            except Exception as error:  # the test reads it below
                outcome.append(error)

        thread = threading.Thread(target=pull)
        thread.start()
        time.sleep(1)  # the loser is waiting on the lock now
        winner.commit()
        thread.join(30)
        assert not thread.is_alive()
        assert len(outcome) == 1 and not isinstance(outcome[0], Exception), outcome
    finally:
        winner.close()
        loser.close()


def test_a_first_pull_of_the_day_behind_a_held_location_lock_gives_up_with_a_named_error(
    db_url: str, place: tuple[UUID, UUID, UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    """TM-287 F2/S1: it waits at most the lock timeout, then raises SyncDayBusy (retry later)."""
    tenant, here, _ = place
    monkeypatch.setattr(sync_read, "LOCK_TIMEOUT", "300ms")
    with _role_conn(db_url) as setup:
        _forget_the_day(setup, tenant, here)
    holder = _role_conn(db_url)
    reader = _role_conn(db_url)
    try:
        holder.execute("select app.lock_sync(%s, %s)", (tenant, here))
        started = time.monotonic()
        with pytest.raises(SyncDayBusy):
            read_pull_page(reader, tenant, here, encode_cursor(here, 0), 5)
        assert time.monotonic() - started < 10
        with pytest.raises(SyncDayBusy):
            read_snapshot_scope(reader, tenant, here)
        holder.rollback()
        assert read_pull_page(reader, tenant, here, encode_cursor(here, 0), 5)  # later it works
    finally:
        holder.close()
        reader.close()


def test_a_location_of_another_tenant_is_refused(
    conn: Conn, place: tuple[UUID, UUID, UUID]
) -> None:
    """TM-287 F6: the day is recorded only for a location that belongs to the tenant."""
    tenant, here, _ = place
    other = conn.execute(
        "select id from public.tenant where id <> %s limit 1", (tenant,)
    ).fetchone()
    conn.rollback()
    stranger = other[0] if other else uuid4()
    with pytest.raises(psycopg.errors.NoDataFound):
        read_pull_page(conn, stranger, here, encode_cursor(here, 0), 5)
    with pytest.raises(psycopg.errors.NoDataFound):
        read_snapshot_scope(conn, stranger, here)
