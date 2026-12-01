"""TM-121: app.next_sync_seq gives a location's sync numbers to one transaction at a time.

A pull reads "everything after cursor N". If a writer could take N+1, a second writer take N+2
and commit first, a pull in between would move the cursor to N+2 and never see N+1. So the
second writer must wait for the first. pgTAP runs in one transaction and cannot show that; here
two real connections do. Nothing is committed: both transactions roll back.
"""

from typing import Any

import psycopg
import pytest

pytestmark = pytest.mark.db

NEXT = "select app.next_sync_seq(%s, %s)"


def one(conn: psycopg.Connection[Any], sql: str, args: tuple[Any, ...] = ()) -> Any:
    row = conn.execute(sql, args).fetchone()
    assert row is not None
    return row[0]


def test_a_second_writer_waits_for_the_first_and_no_number_is_skipped(db_url: str) -> None:
    waiting = "-c lock_timeout=500ms"  # the second writer gives up instead of hanging the test
    with psycopg.connect(db_url) as a, psycopg.connect(db_url, options=waiting) as b:
        rows = a.execute(
            """select l.tenant_id, l.id from public.location l
               where l.tenant_id = (select tenant_id from public.location
                                    group by tenant_id having count(*) >= 2
                                    order by tenant_id limit 1)
               order by l.id limit 2"""
        ).fetchall()
        assert len(rows) == 2, "the seed has a tenant with two locations"
        (tenant, here), (_, there) = rows
        a.rollback()

        first = one(a, NEXT, (tenant, here))
        assert one(a, NEXT, (tenant, here)) == first + 1  # the same transaction goes on

        with pytest.raises(psycopg.errors.LockNotAvailable):
            b.execute(NEXT, (tenant, here))
        b.rollback()
        # another location is another counter: no waiting
        other = one(b, NEXT, (tenant, there))
        b.rollback()

        a.rollback()
        # the first writer never committed, so its numbers were never given out
        assert one(b, NEXT, (tenant, here)) == first
        assert one(b, NEXT, (tenant, there)) == other
        b.rollback()
