"""What the database copies from the Tamal contract stays in step with it.

app.role_permissions (SQL, read by the row-level security policies) says exactly what
tamal_contracts.permissions says, and app.is_sync_flags accepts every tamal_contracts.pos.SyncFlag.
Change the contract and this fails until a migration follows.
"""

import psycopg
import pytest

from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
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


def test_the_database_accepts_every_sync_flag_of_the_contract(db_url: str) -> None:
    """A flag the contract has and the database lacks would refuse a sale that happened. The
    database may know more flags than this branch of the contract (v0.2 adds two)."""
    flags = [flag.value for flag in SyncFlag]
    with psycopg.connect(db_url) as conn:
        each = conn.execute(
            "select f, app.is_sync_flags(array[f]) from unnest(%s::text[]) f", (flags,)
        ).fetchall()
        unknown = conn.execute("select app.is_sync_flags(array['not_a_flag'])").fetchone()
    assert [flag for flag, accepted in each if not accepted] == []
    assert len(each) == len(flags)
    assert unknown == (False,)
