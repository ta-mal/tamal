"""TM-161: a device token against the database (`mermia_api.v1.pos_device`)."""

from contextlib import contextmanager

import pytest
from push_rig import Rig
from route_rig import give_token

from mermia_api.v1 import pos_device
from mermia_api.v1.errors import ApiError
from mermia_api.v1.pos_device import find_device, new_device_token, pos_connection, token_hash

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
        find_device(rig.conn, new_device_token())
    assert (e.value.status, e.value.body.code) == (401, "unauthenticated")


def test_an_unpaired_device_is_revoked(rig: Rig) -> None:
    tablet = rig.device()
    token = give_token(rig, tablet)
    rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (tablet,))
    rig.conn.commit()
    with pytest.raises(ApiError) as e:
        find_device(rig.conn, token)
    assert (e.value.status, e.value.body.code) == (401, "device_revoked")


def test_a_pos_connection_is_service_role_from_the_start(
    db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Security F7: a helper that forgets `set local role` still never runs as the login."""
    monkeypatch.setenv("MERMIA_DB_URL", db_url)
    with contextmanager(pos_connection)() as conn:
        assert conn.info.transaction_status.name == "IDLE"  # what the POS layers require
        assert conn.execute("select current_user").fetchone() == ("service_role",)
        conn.rollback()
        with conn.transaction():
            conn.execute("set local role service_role")
        assert conn.execute("select current_user").fetchone() == ("service_role",)


def test_the_known_tokens_load_has_every_paired_hash(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#335: what `pos_strangers` checks a token it never saw against, before refusing it. An
    un-paired device's token is not there: it counts against its address like a stranger's."""
    monkeypatch.setenv("MERMIA_DB_URL", db_url)
    paired, unpaired = rig.device(), rig.device()
    kept, dropped = give_token(rig, paired), give_token(rig, unpaired)
    rig.conn.execute("update public.pos_device set revoked_at = now() where id = %s", (unpaired,))
    rig.conn.commit()
    loaded = pos_device._all_token_hashes()
    assert loaded is not None
    assert token_hash(kept) in loaded
    assert token_hash(dropped) not in loaded
    assert token_hash(new_device_token()) not in loaded


def test_the_known_tokens_load_waits_for_no_connection(
    db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every POS connection in use: no load (the caller refuses as before), nothing held."""
    monkeypatch.setenv("MERMIA_DB_URL", db_url)
    monkeypatch.setenv("TAMAL_POS_DB_CONNECTIONS", "1")
    pos_device.connection_slots.cache_clear()
    try:
        with pos_device.connection_slot():
            assert pos_device._all_token_hashes() is None
        assert pos_device._all_token_hashes() is not None
    finally:
        pos_device.connection_slots.cache_clear()


def test_the_lookup_leaves_no_transaction_open(rig: Rig) -> None:
    """`sync_read` and `push_apply` need an idle connection after it."""
    found = find_device(rig.conn, give_token(rig, rig.device()))
    assert found is not None
    assert rig.conn.info.transaction_status.name == "IDLE"
