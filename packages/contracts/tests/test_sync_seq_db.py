"""TM-121, TM-257: the changes of a location become visible in the order of their numbers.

A pull reads "everything after cursor N" (docs/tamal/03-api-contract.md section 5.5). The hole
to keep shut: one writer takes N+1, a second takes N+2 and commits first, a device pulls up to
N+2, then N+1 commits and is never seen. Two things shut it, and each has a test here:

- A location's numbers are given to one transaction at a time: the second writer waits until
  the first commits (the row of `sync_counter` stays locked).
- The database takes the number itself, in the statement that writes the row (the `touch_sync`
  triggers), so a writer cannot bring a number it took earlier, elsewhere or by hand.

pgTAP runs in one transaction and cannot show either; here real connections do. The waits are
polls of `pg_locks` for the second writer's own backend, as in the recipe-lock test: if the
writers were not serialized, B would finish by itself and the test fails at once.

The tests that commit use throwaway orders of a seeded location and delete them at the end;
the location's counter keeps the numbers they took (a counter never goes back).
"""

import time
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest

pytestmark = pytest.mark.db

LOCK_TIMEOUT = "-c lock_timeout=60s"  # a stuck lock fails the test instead of hanging it
BLOCKED_POLLS = 600
BLOCKED_STEP_S = 0.1
RESULT_TIMEOUT_S = 90

NEXT = "select app.next_sync_seq(%s, %s)"
HEAD = "select app.sync_head(%s, %s)"
INSERT_ORDER = """
    insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel,
                                  opened_at, opened_by, assigned_to, device_id,
                                  client_updated_at, change_seq)
    values (%s, %s, %s, current_date, %s, 'counter', now(), gen_random_uuid(),
            gen_random_uuid(), gen_random_uuid(), now(), %s)
    returning change_seq"""
AFTER = """
    select id, change_seq from public.pos_order
    where tenant_id = %s and location_id = %s and change_seq > %s order by change_seq"""

Conn = psycopg.Connection[Any]


def one(conn: Conn, sql: str, args: tuple[Any, ...] = ()) -> Any:
    row = conn.execute(sql, args).fetchone()
    assert row is not None
    return row[0]


@pytest.fixture
def place(db_url: str) -> tuple[UUID, UUID, UUID]:
    """A seeded tenant with two of its locations: (tenant, here, there)."""
    with psycopg.connect(db_url) as conn:
        rows = conn.execute(
            """select l.tenant_id, l.id from public.location l
               where l.tenant_id = (select tenant_id from public.location
                                    group by tenant_id having count(*) >= 2
                                    order by tenant_id limit 1)
               order by l.id limit 2"""
        ).fetchall()
    assert len(rows) == 2, "the seed has a tenant with two locations"
    return rows[0][0], rows[0][1], rows[1][1]


@pytest.fixture
def orders(db_url: str) -> Iterator[list[UUID]]:
    """Ids of the throwaway orders a test commits; they and their checks are removed after."""
    ids: list[UUID] = []
    try:
        yield ids
    finally:
        with psycopg.connect(db_url) as conn:
            conn.execute("delete from public.pos_check where order_id = any(%s)", (ids,))
            conn.execute("delete from public.pos_order where id = any(%s)", (ids,))


def wait_until_blocked(db_url: str, pid: int, outcome: Future[Any]) -> None:
    """Return once backend `pid` waits for a lock. Fails if it finishes first: then it never
    waited for the writer before it."""
    with psycopg.connect(db_url, autocommit=True) as watcher:
        for _ in range(BLOCKED_POLLS):
            if one(watcher, "select count(*) from pg_locks where pid = %s and not granted", (pid,)):
                return
            if outcome.done():
                pytest.fail(f"the second writer did not wait for the first: {outcome}")
            time.sleep(BLOCKED_STEP_S)
    pytest.fail("the second writer never waited for the first")


def test_a_second_writer_waits_for_the_first_and_no_number_is_skipped(
    db_url: str, place: tuple[UUID, UUID, UUID]
) -> None:
    tenant, here, there = place
    waiting = "-c lock_timeout=500ms"  # the second writer gives up instead of hanging the test
    with psycopg.connect(db_url) as a, psycopg.connect(db_url, options=waiting) as b:
        first = one(a, NEXT, (tenant, here))
        assert one(a, NEXT, (tenant, here)) == first + 1  # the same transaction goes on

        with pytest.raises(psycopg.errors.LockNotAvailable):
            b.execute(NEXT, (tenant, here))
        b.rollback()
        # locking without taking a number waits for the same row
        with pytest.raises(psycopg.errors.LockNotAvailable):
            b.execute("select app.lock_sync(%s, %s)", (tenant, here))
        b.rollback()
        # another location is another counter: no waiting
        other = one(b, NEXT, (tenant, there))
        b.rollback()

        a.rollback()
        # the first writer never committed, so its numbers were never given out
        assert one(b, NEXT, (tenant, here)) == first
        assert one(b, NEXT, (tenant, there)) == other
        b.rollback()


def test_a_lower_number_never_becomes_visible_after_a_higher_one(
    db_url: str, place: tuple[UUID, UUID, UUID], orders: list[UUID]
) -> None:
    """The classic hole, tried for real: A writes an order and stays open; B writes another one
    of the same location. B must not get its number, let alone commit, before A is visible."""
    tenant, here, _ = place
    order_a, order_b = uuid4(), uuid4()
    orders += [order_a, order_b]
    a = psycopg.connect(db_url, options=LOCK_TIMEOUT)
    b = psycopg.connect(db_url, options=LOCK_TIMEOUT)
    reader = psycopg.connect(db_url, autocommit=True)  # a pull: sees only what is committed
    try:
        before = one(reader, HEAD, (tenant, here))
        number_a = one(a, INSERT_ORDER, (order_a, tenant, here, "T-A", 0))
        assert number_a == before + 1

        def write_b() -> int:
            number: int = one(b, INSERT_ORDER, (order_b, tenant, here, "T-B", 0))
            b.commit()
            return number

        with ThreadPoolExecutor(1) as pool:
            outcome = pool.submit(write_b)
            wait_until_blocked(db_url, b.info.backend_pid, outcome)
            # A is open and B waits: a device that pulls now is given nothing, and stays at `before`
            assert one(reader, HEAD, (tenant, here)) == before
            assert reader.execute(AFTER, (tenant, here, before)).fetchall() == []
            a.commit()
            number_b = outcome.result(timeout=RESULT_TIMEOUT_S)

        assert number_b == number_a + 1  # B's number was only given out after A was visible
        assert reader.execute(AFTER, (tenant, here, before)).fetchall() == [
            (order_a, number_a),
            (order_b, number_b),
        ]
        assert one(reader, HEAD, (tenant, here)) == number_b
    finally:
        a.rollback()
        b.rollback()
        a.close()
        b.close()
        reader.close()


def test_a_writer_cannot_bring_its_own_number(
    db_url: str, place: tuple[UUID, UUID, UUID], orders: list[UUID]
) -> None:
    """The same hole built by hand: A takes a number in a transaction of its own (committed, so
    no lock is left), B writes and commits a later one, and only then A writes its row with the
    old number. The database ignores it: A's row gets the number of the moment it is written."""
    tenant, here, _ = place
    order_a, order_b = uuid4(), uuid4()
    orders += [order_a, order_b]
    with psycopg.connect(db_url) as a, psycopg.connect(db_url) as b:
        stale = one(a, NEXT, (tenant, here))
        a.commit()
        number_b = one(b, INSERT_ORDER, (order_b, tenant, here, "T-B", 0))
        b.commit()
        assert number_b > stale
        # a device pulls here and stands at number_b; nothing may now appear at or below it
        number_a = one(a, INSERT_ORDER, (order_a, tenant, here, "T-A", stale))
        a.commit()
        assert number_a > number_b
        again = one(
            a,
            "update public.pos_order set note = 'x', change_seq = %s where id = %s "
            "returning change_seq",
            (stale, order_b),
        )
        a.commit()
        assert again > number_a
        assert a.execute(AFTER, (tenant, here, number_b)).fetchall() == [
            (order_a, number_a),
            (order_b, again),
        ]


def test_a_change_to_part_of_a_stored_order_gives_the_order_a_new_number(
    db_url: str, place: tuple[UUID, UUID, UUID], orders: list[UUID]
) -> None:
    """A later transaction that only adds or removes a part of an order (here a check) must
    still move the order past every cursor given so far: the pull sends the order whole."""
    tenant, here, _ = place
    order, check = uuid4(), uuid4()
    orders.append(order)
    with psycopg.connect(db_url) as conn:
        stored = one(conn, INSERT_ORDER, (order, tenant, here, "T-C", 0))
        conn.commit()
        conn.execute(
            "insert into public.pos_check (id, tenant_id, location_id, order_id, seq) "
            "values (%s, %s, %s, %s, 1)",
            (check, tenant, here, order),
        )
        conn.commit()
        with_check = one(conn, "select change_seq from public.pos_order where id = %s", (order,))
        assert with_check > stored
        assert with_check == one(conn, HEAD, (tenant, here))
        conn.execute("delete from public.pos_check where id = %s", (check,))
        conn.commit()
        without = one(conn, "select change_seq from public.pos_order where id = %s", (order,))
        assert without > with_check
        assert without == one(conn, HEAD, (tenant, here))
