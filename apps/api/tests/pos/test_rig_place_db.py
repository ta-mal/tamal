"""TM-767: the `place` and `rig` fixtures pick the seeded tenant, whatever other tenants exist.

A test that makes a tenant of its own before the rig (the `w` world of `expenses_rig.py`: two
locations, no menu) used to be picked by `place` whenever its random id sorted below the seed's, and
the rig then failed with "the seed has a menu item at the location". The decoy below always sorts
first, so the old fixture fails every run instead of one run in a hundred.
"""

from collections.abc import Iterator
from uuid import UUID, uuid4

import psycopg
import pytest
from conformance_rig import Account
from push_rig import Rig

pytestmark = pytest.mark.db

LOWEST = UUID("00000000-0000-0000-0000-000000000767")


@pytest.fixture
def decoy(db_url: str) -> Iterator[Account]:
    """A committed tenant with two locations and no menu, whose id sorts before every other."""
    with psycopg.connect(db_url, autocommit=True) as admin:
        account = Account(admin, tenant=LOWEST)
        account.create()
        for _ in range(2):
            admin.execute(
                "insert into public.location (id, tenant_id, name, timezone, business_day_cutoff)"
                " values (%s, %s, 'Sucursal', 'America/Mexico_City', '04:00')",
                (uuid4(), LOWEST),
            )
        try:
            yield account
        finally:
            account.remove()


def test_the_rig_skips_a_tenant_that_has_no_menu(decoy: Account, rig: Rig) -> None:
    assert rig.tenant != decoy.tenant
