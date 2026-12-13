"""What the database copies from the Tamal contract stays in step with it.

app.role_permissions (SQL, read by the row-level security policies) says exactly what
tamal_contracts.permissions says, and app.sync_flags is exactly tamal_contracts.pos.SyncFlag.
Change the contract and this fails until a migration follows.
"""

import psycopg
import pytest

from tamal_contracts.permissions import (
    PIN_SESSION_EXCLUDED_PERMISSIONS,
    PIN_SESSION_HELD_WRITES,
    ROLE_PERMISSIONS,
    Permission,
    Role,
    pin_session_permissions,
)
from tamal_contracts.pos import SyncFlag

pytestmark = pytest.mark.db


def test_sql_role_permissions_equal_the_contract(db_url: str) -> None:
    with psycopg.connect(db_url) as conn:
        in_db = {
            role: set(perms)
            for role, perms in conn.execute(
                """select r::text, app.role_permissions(r::text)
                   from unnest(enum_range(null::app.member_role)) r"""
            )
        }
    assert in_db == {
        role.value: {p.value for p in perms} for role, perms in ROLE_PERMISSIONS.items()
    }


def test_database_roles_are_the_contract_roles(db_url: str) -> None:
    with psycopg.connect(db_url) as conn:
        row = conn.execute("select enum_range(null::app.member_role)::text[]").fetchone()
    assert row is not None
    assert set(row[0]) == {role.value for role in Role}


def test_policies_name_real_permissions(db_url: str) -> None:
    with psycopg.connect(db_url) as conn:
        named = [
            perm
            for (perm,) in conn.execute(
                """select substring(obj_description(c.oid, 'pg_class') from 'perm=([a-z_.]+)')
                   from pg_class c
                   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
                     and obj_description(c.oid, 'pg_class') like '%perm=%'"""
            )
        ]
    assert named, "no table names a permission"
    assert set(named) <= {p.value for p in Permission}


def test_the_database_has_exactly_the_sync_flags_of_the_contract(db_url: str) -> None:
    """A flag the contract has and the database lacks would refuse a sale that happened; one the
    database has and the contract lacks could be stored and never read back."""
    with psycopg.connect(db_url) as conn:
        row = conn.execute("select app.sync_flags()").fetchone()
        accepted = conn.execute(
            "select app.is_sync_flags(app.sync_flags()), app.is_sync_flags(array['not_a_flag'])"
        ).fetchone()
    assert row is not None
    assert sorted(row[0]) == sorted(flag.value for flag in SyncFlag)
    assert len(set(row[0])) == len(row[0])
    assert accepted == (True, False)


def test_a_pin_session_holds_what_the_contract_says(db_url: str) -> None:
    """The six permissions a PIN never opens are the contract's. For every role the policies'
    answer is the role less those for a PIN session, the whole role for an account, and for a
    session that does not say how it came in the same as for a PIN. A PIN session's listed
    permissions are that, less the back-office writes (#593), which the database's writers refuse
    without an account anyway."""
    claims = "select set_config('request.jwt.claims', %s, true)"
    asked = "select p from unnest(%s::text[]) p where app.has_permission(p)"
    every = [p.value for p in Permission]
    with psycopg.connect(db_url) as conn:
        row = conn.execute("select app.pin_session_excluded_permissions()").fetchone()
        assert row is not None
        assert sorted(row[0]) == sorted(p.value for p in PIN_SESSION_EXCLUDED_PERMISSIONS)
        for role in Role:
            by_pin = sorted(
                p.value for p in ROLE_PERMISSIONS[role] - PIN_SESSION_EXCLUDED_PERMISSIONS
            )
            listed = set(pin_session_permissions(role))
            assert listed == set(ROLE_PERMISSIONS[role]) - PIN_SESSION_EXCLUDED_PERMISSIONS - (
                PIN_SESSION_HELD_WRITES
            )
            by_account = sorted(p.value for p in ROLE_PERMISSIONS[role])
            for session, want in (("pin", by_pin), ("account", by_account), (None, by_pin)):
                said = "" if session is None else f', "session": "{session}"'
                conn.execute(claims, (f'{{"app_role": "{role.value}"{said}}}',))
                held = sorted(p for (p,) in conn.execute(asked, (every,)))
                assert held == want, (role, session)
        conn.rollback()
