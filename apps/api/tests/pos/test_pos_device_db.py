"""TM-161: a device token against the database (`mermia_api.v1.pos_device`)."""

import secrets

import pytest
from push_rig import Rig
from route_rig import give_token

from mermia_api.v1.errors import ApiError
from mermia_api.v1.pos_device import find_device

pytestmark = pytest.mark.db


def test_a_token_names_its_device_and_the_rows_tenant_and_location(rig: Rig) -> None:
    there = rig.device(rig.there)
    found = find_device(rig.conn, give_token(rig, there))
    assert (found.id, found.tenant_id, found.location_id) == (there, rig.tenant, rig.there)
    assert found.verifier_key_salt == rig.salts[there]
    assert found.verifier_key_version == 1


def test_an_unknown_token_is_unauthenticated(rig: Rig) -> None:
    rig.device()
    with pytest.raises(ApiError) as e:
        find_device(rig.conn, secrets.token_urlsafe(32))
    assert (e.value.status, e.value.body.code) == (401, "unauthenticated")


def test_an_unpaired_device_is_revoked(rig: Rig) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (tablet,))
    rig.conn.commit()
    with pytest.raises(ApiError) as e:
        find_device(rig.conn, token)
    assert (e.value.status, e.value.body.code) == (401, "device_revoked")


def test_the_lookup_leaves_no_transaction_open(rig: Rig) -> None:
    """`sync_read` and `push_apply` need an idle connection after it."""
    found = find_device(rig.conn, give_token(rig, rig.device()))
    assert found is not None
    assert rig.conn.info.transaction_status.name == "IDLE"
