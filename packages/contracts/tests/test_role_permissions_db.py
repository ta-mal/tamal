"""app.role_permissions (SQL, read by the row-level security policies) says exactly what
tamal_contracts.permissions says. Change one and this fails until the other follows."""

import psycopg
import pytest

from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role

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
