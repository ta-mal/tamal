"""Fixtures the pos database tests share: the database URL, a service_role connection, a place."""

import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig, open_price

Conn = psycopg.Connection[Any]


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
    """A seeded tenant with two of its locations: (tenant, here, there). Only a tenant with a menu
    counts: other tests commit tenants of their own (two locations, no menu) while this runs
    (TM-767), and one of them sorting first must not be picked."""
    rows = conn.execute(
        """select l.tenant_id, l.id from public.location l
           where l.tenant_id = (select tenant_id from public.location
                                where tenant_id in (select tenant_id from public.menu_item
                                                    where is_active and kind <> 'modifier')
                                group by tenant_id having count(*) >= 2
                                order by tenant_id limit 1)
           order by l.id limit 2"""
    ).fetchall()
    conn.rollback()
    assert len(rows) == 2, "the seed has a tenant with two locations"
    return rows[0][0], rows[0][1], rows[1][1]


@pytest.fixture
def rig(conn: Conn, db_url: str, place: tuple[UUID, UUID, UUID]) -> Iterator[Rig]:
    tenant, here, there = place
    item = conn.execute(
        """select id from public.menu_item
           where tenant_id = %s and is_active and kind <> 'modifier'
             and (location_id is null or location_id = %s)
           order by id limit 1""",
        (tenant, here),
    ).fetchone()
    conn.rollback()
    assert item is not None, "the seed has a menu item at the location"
    r = Rig(conn=conn, db_url=db_url, tenant=tenant, here=here, there=there, item=item[0])
    # The rig sells its item at whatever price a test picks: open price, so no line of it is held
    # `price_changed` (#310) unless a test means it to be (test_price_changed_db.py).
    open_price(db_url, item[0], True)
    try:
        yield r
    finally:
        r.cleanup()
        open_price(db_url, item[0], False)


CUTOVER = "2026-10-12"
"""The Tamal start date the sales-facts tests give the rig's location: the day after the seed's
last SR day there, before the location's window opens (the day its first device was created,
minus 1: the rig's devices are created on 2026-11-03, `push_rig.PAIRED`)."""


@pytest.fixture
def sales_day(conn: Conn, rig: Rig) -> None:
    """The sales-facts tests sell in 2027 (days no seed sells on): pin the business today after
    them, so their days are inside the window the facts are projected in (TM-291). The location
    gets a cut-over date (no POS fact counts without one), and every push carries the PIN
    sessions behind its acts, so an order is held only when a test means it to be."""
    conn.execute("set app.today = '2027-06-30'")
    conn.execute("set local role postgres")
    conn.execute(
        """insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)
           values (%s, %s, %s)""",
        (rig.tenant, rig.here, CUTOVER),
    )
    conn.commit()
    rig.prove = True
