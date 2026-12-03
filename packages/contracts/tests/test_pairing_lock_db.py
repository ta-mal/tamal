"""TM-272, TM-273: the counts behind the pairing ceiling and the PIN-collision limit hold under
parallel requests.

- `app.pairing_wait` counts the wrong codes of all addresses together only for an address that
  already has one. Two such addresses are counted one after the other (a lock until commit), so
  parallel requests cannot all read "199" and all go. An address with no wrong code takes no
  such lock: a flood of wrong codes never makes a clean pairing wait in line.
- `app.set_pin_lookups` counts a manager's collisions one call at a time, so parallel calls of one
  manager cannot all read "4 of 5" and all try.

pgTAP runs in one transaction and cannot show either; here real connections do. Rows are
committed with addresses and people made for the test and removed after it.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest

pytestmark = pytest.mark.db

WAITING = "-c lock_timeout=500ms"  # a second caller gives up instead of hanging the test

Conn = psycopg.Connection[Any]


def one(conn: Conn, sql: str, args: tuple[Any, ...] = ()) -> Any:
    row = conn.execute(sql, args).fetchone()
    assert row is not None
    return row[0]


@pytest.fixture
def addresses(db_url: str) -> Iterator[list[str]]:
    """Three keyed-hash addresses; their wrong codes are removed after the test."""
    made = [uuid4().hex + uuid4().hex for _ in range(3)]
    try:
        yield made
    finally:
        with psycopg.connect(db_url) as conn:
            conn.execute(
                "delete from public.device_pairing_failure where address = any(%s)", (made,)
            )


def test_addresses_with_a_wrong_code_are_counted_one_at_a_time(
    db_url: str, addresses: list[str]
) -> None:
    first, second, clean = addresses
    with psycopg.connect(db_url) as setup:
        for address in (first, second):
            setup.execute("select app.pairing_failed(%s)", (address,))
    with psycopg.connect(db_url) as a, psycopg.connect(db_url, options=WAITING) as b:
        assert (
            one(a, "select app.pairing_wait(%s)", (first,)) == 0
        )  # A holds the count until it commits

        with pytest.raises(psycopg.errors.LockNotAvailable):
            b.execute("select app.pairing_wait(%s)", (second,))
        b.rollback()
        # an address with no wrong code goes at once, while A still holds the count
        assert one(b, "select app.pairing_wait(%s)", (clean,)) == 0
        b.rollback()

        a.commit()
        assert one(b, "select app.pairing_wait(%s)", (second,)) == 0
        b.rollback()


@pytest.fixture
def person(db_url: str) -> Iterator[tuple[UUID, UUID, UUID, UUID]]:
    """A seeded location with a person linked to it and a manager: (tenant, location, staff, user).
    The person, the link, the manager and their log rows are removed after the test."""
    staff, user = uuid4(), uuid4()
    with psycopg.connect(db_url) as conn:
        tenant, location = conn.execute(
            "select tenant_id, id from public.location order by tenant_id, id limit 1"
        ).fetchone() or (None, None)
        assert tenant is not None, "the seed has a location"
        conn.execute(
            "insert into public.app_user (id, name) values (%s, 'Gerente de prueba')", (user,)
        )
        conn.execute(
            "insert into public.staff (id, tenant_id, display_name, pos_role)"
            " values (%s, %s, 'Prueba', 'waiter')",
            (staff, tenant),
        )
        conn.execute(
            "insert into public.staff_location (tenant_id, staff_id, location_id)"
            " values (%s, %s, %s)",
            (tenant, staff, location),
        )
    try:
        yield tenant, location, staff, user
    finally:
        with psycopg.connect(db_url) as conn:
            conn.execute("delete from public.staff_location where staff_id = %s", (staff,))
            conn.execute("delete from public.staff where id = %s", (staff,))
            # audit_log is append-only for every role; the test's rows stay, the user with them
            if not one(
                conn, "select count(*) from public.audit_log where actor_user_id = %s", (user,)
            ):
                conn.execute("delete from public.app_user where id = %s", (user,))


def test_one_managers_pin_tries_are_counted_one_at_a_time(
    db_url: str, person: tuple[UUID, UUID, UUID, UUID]
) -> None:
    tenant, location, staff, user = person
    set_pin = (
        "select outcome from app.set_pin_lookups(%s, %s, %s, array[%s]::uuid[], array[%s]::bytea[])"
    )
    with psycopg.connect(db_url) as a, psycopg.connect(db_url, options=WAITING) as b:
        assert one(a, set_pin, (tenant, staff, user, location, uuid4().bytes)) == "set"

        with pytest.raises(psycopg.errors.LockNotAvailable):
            b.execute(set_pin, (tenant, staff, user, location, uuid4().bytes))
        b.rollback()

        a.rollback()
        assert one(b, set_pin, (tenant, staff, user, location, uuid4().bytes)) == "set"
        b.rollback()
