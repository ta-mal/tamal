"""Fixtures the pos database tests share: the database URL, a service_role connection, a place."""

import os
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig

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
    try:
        yield r
    finally:
        r.cleanup()


@pytest.fixture
def sales_day(conn: Conn) -> None:
    """The sales-facts tests sell in 2027 (days no seed sells on): pin the business today after
    them, so their days are inside the window the facts are projected in (TM-291)."""
    conn.execute("set app.today = '2027-06-30'")
    conn.commit()
