"""TM-272, TM-273: the counts behind the pairing ceiling and the PIN-collision limit hold under
parallel requests.

- `app.pairing_wait` counts the wrong codes of all addresses together only for an address that
  already has one. Two such addresses are counted one after the other (a lock until commit), so
  parallel requests cannot all read "199" and all go. An address with no wrong code takes no
  such lock: a flood of wrong codes never makes a clean pairing wait in line.
- `app.set_pin_lookups` counts a manager's collisions one call at a time, so parallel calls of one
  manager cannot all read "4 of 5" and all try.
- A collision is answered as a value, so the backend commits it and its log row counts.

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


def add_place(conn: Conn, tenant: UUID, location: UUID, staff: UUID) -> None:
    """A location made for the test and a person linked to it."""
    conn.execute(
        "insert into public.location (tenant_id, id, name, timezone)"
        " values (%s, %s, 'Sucursal de prueba', 'America/Mexico_City')",
        (tenant, location),
    )
    conn.execute(
        "insert into public.staff (id, tenant_id, display_name, pos_role)"
        " values (%s, %s, 'Prueba', 'waiter')",
        (staff, tenant),
    )
    conn.execute(
        "insert into public.staff_location (tenant_id, staff_id, location_id) values (%s, %s, %s)",
        (tenant, staff, location),
    )


def remove_places(conn: Conn, tenant: UUID, locations: list[UUID], staff: list[UUID]) -> None:
    """Remove the test's locations, their links, the given people and any colleague a test linked
    there. Triggers are off because sync_counter has no_row_delete and the foreign keys follow:
    every row that names a location goes first."""
    linked = [
        r[0]
        for r in conn.execute(
            "select staff_id from public.staff_location where location_id = any(%s)", (locations,)
        ).fetchall()
    ]
    people = [*staff, *linked]
    conn.execute("set session_replication_role = replica")
    conn.execute(
        "delete from public.sync_change where tenant_id = %s"
        " and (location_id = any(%s) or (entity_type = 'staff' and entity_id = any(%s)))",
        (tenant, locations, people),
    )
    conn.execute("delete from public.sync_counter where location_id = any(%s)", (locations,))
    conn.execute("delete from public.staff_location where location_id = any(%s)", (locations,))
    conn.execute("delete from public.staff where tenant_id = %s and id = any(%s)", (tenant, people))
    conn.execute("delete from public.location where id = any(%s)", (locations,))
    conn.execute("set session_replication_role = origin")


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
    """A location made for the test in a seeded tenant, a person linked to it and a manager of the
    tenant: (tenant, location, staff, user). Collisions at that location never add up across runs.
    Everything is removed after the test except the manager's log rows (audit_log is append-only)
    and, when there are any, the manager with them."""
    staff, user, location = uuid4(), uuid4(), uuid4()
    with psycopg.connect(db_url) as conn:
        tenant = one(conn, "select tenant_id from public.location order by tenant_id, id limit 1")
        # the counters the tenant has now: the ones the test makes are removed after it
        counters_before = [
            r[0]
            for r in conn.execute(
                "select location_id from public.sync_counter where tenant_id = %s", (tenant,)
            ).fetchall()
        ]
        add_place(conn, tenant, location, staff)
        conn.execute(
            "insert into public.app_user (id, name) values (%s, 'Gerente de prueba')", (user,)
        )
        conn.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
            " values (%s, %s, 'manager', null, true)",
            (tenant, user),
        )
    try:
        yield tenant, location, staff, user
    finally:
        with psycopg.connect(db_url) as conn:
            remove_places(conn, tenant, [location], [staff])
            # The sync_catalog triggers record a staff change at the person's linked location and
            # make a counter at every location of the tenant. The counters are never deleted by
            # design (no_row_delete), so they go with triggers off, like the places above: the
            # ones the tenant did not have before the test would otherwise stay in the demo
            # tenant after every run.
            conn.execute("set session_replication_role = replica")
            conn.execute(
                "delete from public.sync_counter where tenant_id = %s"
                " and location_id <> all(%s::uuid[])",
                (tenant, counters_before),
            )
            conn.execute("set session_replication_role = origin")
            conn.execute("delete from public.membership where user_id = %s", (user,))
            if not one(
                conn, "select count(*) from public.audit_log where actor_user_id = %s", (user,)
            ):
                conn.execute("delete from public.app_user where id = %s", (user,))


@pytest.fixture
def elsewhere(db_url: str, person: tuple[UUID, UUID, UUID, UUID]) -> Iterator[tuple[UUID, UUID]]:
    """A second location of the same tenant with its own person: (location, staff)."""
    tenant = person[0]
    location, staff = uuid4(), uuid4()
    with psycopg.connect(db_url) as conn:
        add_place(conn, tenant, location, staff)
    try:
        yield location, staff
    finally:
        with psycopg.connect(db_url) as conn:
            remove_places(conn, tenant, [location], [staff])


def test_one_managers_pin_tries_are_counted_one_at_a_time(
    db_url: str, person: tuple[UUID, UUID, UUID, UUID], elsewhere: tuple[UUID, UUID]
) -> None:
    """The second call sets another person's PIN at another location, so the only thing the two
    calls share is the manager: without the manager lock the second would not wait."""
    tenant, location, staff, user = person
    other_location, other_staff = elsewhere
    set_pin = (
        "select outcome from app.set_pin_lookups(%s, %s, %s, array[%s]::uuid[], array[%s]::bytea[])"
    )
    with psycopg.connect(db_url) as a, psycopg.connect(db_url, options=WAITING) as b:
        assert one(a, set_pin, (tenant, staff, user, location, uuid4().bytes)) == "set"

        with pytest.raises(psycopg.errors.LockNotAvailable):
            b.execute(set_pin, (tenant, other_staff, user, other_location, uuid4().bytes))
        b.rollback()

        a.rollback()
        assert one(b, set_pin, (tenant, other_staff, user, other_location, uuid4().bytes)) == "set"
        b.rollback()


def test_a_collision_is_an_answer_so_its_log_row_commits(
    db_url: str, person: tuple[UUID, UUID, UUID, UUID]
) -> None:
    """'pin_taken' is a value, not an error: the backend commits it, and the collision then counts
    for every later call (a rollback would forget it, so the backend must commit)."""
    tenant, location, staff, user = person
    colleague, taken = uuid4(), uuid4().bytes
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "insert into public.staff (id, tenant_id, display_name, pos_role)"
            " values (%s, %s, 'Colega', 'waiter')",
            (colleague, tenant),
        )
        conn.execute(
            "insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup)"
            " values (%s, %s, %s, %s)",
            (tenant, colleague, location, taken),
        )
    set_pin = (
        "select outcome from app.set_pin_lookups(%s, %s, %s, array[%s]::uuid[], array[%s]::bytea[])"
    )
    with psycopg.connect(db_url) as a, psycopg.connect(db_url) as b:
        assert one(a, set_pin, (tenant, staff, user, location, taken)) == "pin_taken"
        a.commit()
        collisions = (
            "select count(*) from public.audit_log"
            " where actor_user_id = %s and action = 'staff.pin_collision'"
        )
        assert one(b, collisions, (user,)) == 1
