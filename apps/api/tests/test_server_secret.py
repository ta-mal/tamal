"""TM-161: the server secret of docs/tamal/02-data-model.md section 3.6, without a database."""

import base64
import datetime as dt
import hashlib
import hmac
import secrets
from uuid import uuid4

import pytest

from mermia_api.pos.push_store import PushDevice
from mermia_api.server_secret import SEALED_BYTES, ServerSecrets, UnknownSecretVersion, from_env
from tamal_contracts import pin

V1, V2 = secrets.token_bytes(32), secrets.token_bytes(32)
TENANT, STAFF, DEVICE = uuid4(), uuid4(), uuid4()
SALT = secrets.token_bytes(32)


def env(**versions: bytes) -> dict[str, str]:
    return {f"TAMAL_SERVER_SECRET_{k}": base64.b64encode(v).decode() for k, v in versions.items()}


def test_the_verifier_key_is_the_documented_hmac() -> None:
    expected = hmac.new(V1, b"tamal/verifier-key/v1" + DEVICE.bytes + SALT, hashlib.sha256)
    assert ServerSecrets({1: V1}).verifier_key(DEVICE, SALT, 1) == expected.digest()


def test_the_verifier_key_changes_with_device_salt_and_version() -> None:
    keys = ServerSecrets({1: V1, 2: V2})
    first = keys.verifier_key(DEVICE, SALT, 1)
    assert keys.verifier_key(uuid4(), SALT, 1) != first
    assert keys.verifier_key(DEVICE, secrets.token_bytes(32), 1) != first
    assert keys.verifier_key(DEVICE, SALT, 2) != first


def test_a_verifier_key_of_a_version_the_server_lacks_raises() -> None:
    with pytest.raises(LookupError):
        ServerSecrets({1: V1}).verifier_key(DEVICE, SALT, 3)


def test_a_sealed_pin_key_is_61_bytes_starts_with_its_version_and_opens() -> None:
    keys = ServerSecrets({1: V1, 2: V2})
    key = secrets.token_bytes(32)
    sealed = keys.seal_pin_key(TENANT, STAFF, key)
    assert len(sealed) == SEALED_BYTES == 61
    assert sealed[0] == 2  # the newest version seals
    assert keys.open_pin_key(TENANT, STAFF, sealed) == key


def test_the_seal_is_aes_gcm_under_the_documented_key() -> None:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    key = secrets.token_bytes(32)
    sealed = ServerSecrets({1: V1}).seal_pin_key(TENANT, STAFF, key)
    seal_key = hmac.new(V1, b"tamal/pin-key-seal/v1", hashlib.sha256).digest()
    opened = AESGCM(seal_key).decrypt(sealed[1:13], sealed[13:], TENANT.bytes + STAFF.bytes)
    assert opened == key


def test_an_old_version_still_opens() -> None:
    key = secrets.token_bytes(32)
    sealed = ServerSecrets({1: V1}).seal_pin_key(TENANT, STAFF, key)
    assert ServerSecrets({1: V1, 2: V2}).open_pin_key(TENANT, STAFF, sealed) == key


@pytest.mark.parametrize(
    "spoil",
    [
        lambda b: b,  # opened as another person below
        lambda b: b[:-1] + bytes([b[-1] ^ 1]),
        lambda b: bytes([9]) + b[1:],
        lambda b: b[:40],
        lambda b: b"\x01" + b[13:45],  # a bare key with a version byte (the test rigs' stand-in)
    ],
    ids=["other-person", "tampered", "unknown-version", "short", "bare-key"],
)
def test_a_sealed_key_that_does_not_open_answers_none(spoil: object) -> None:
    keys = ServerSecrets({1: V1})
    sealed = keys.seal_pin_key(TENANT, STAFF, secrets.token_bytes(32))
    bad = spoil(sealed)  # type: ignore[operator]
    staff = uuid4() if bad == sealed else STAFF
    assert keys.open_pin_key(TENANT, staff, bad) is None


def test_a_sealed_key_copied_to_another_tenant_does_not_open() -> None:
    keys = ServerSecrets({1: V1})
    sealed = keys.seal_pin_key(TENANT, STAFF, secrets.token_bytes(32))
    assert keys.open_pin_key(uuid4(), STAFF, sealed) is None


def test_proof_keys_open_each_person_and_leave_out_who_does_not_open() -> None:
    keys = ServerSecrets({1: V1})
    device = PushDevice(
        device_id=DEVICE, tenant_id=TENANT, location_id=uuid4(), timezone="America/Mexico_City",
        business_day_cutoff=dt.time(5), verifier_key_salt=SALT, verifier_key_version=1,
    )  # fmt: skip
    key, other = secrets.token_bytes(32), uuid4()
    sealed = {STAFF: keys.seal_pin_key(TENANT, STAFF, key), other: b"\x01" + key}
    answer = keys.proof_keys(device, sealed)
    assert answer == {STAFF: pin.proof_key(keys.verifier_key(DEVICE, SALT, 1), key)}


def test_from_env_reads_every_version() -> None:
    keys = from_env(env(V1=V1, V2=V2) | {"OTHER": "x"})
    assert keys.current == 2
    assert keys.verifier_key(DEVICE, SALT, 1) == ServerSecrets({1: V1}).verifier_key(
        DEVICE, SALT, 1
    )


@pytest.mark.parametrize(
    "environ",
    [
        {},
        {"TAMAL_SERVER_SECRET_V1": base64.b64encode(b"short").decode()},
        {"TAMAL_SERVER_SECRET_V1": "not base64!"},
        {"TAMAL_SERVER_SECRET_V0": base64.b64encode(V1).decode()},
        {"TAMAL_SERVER_SECRET_V256": base64.b64encode(V1).decode()},
        env(V01=V1),
        env(V1=V1, V01=V2),
        env(V1=V1, VX=V2),
    ],
    ids=["missing", "short", "not-base64", "version-0", "version-256", "v01", "v1-and-v01", "vx"],
)
def test_from_env_refuses_a_missing_bad_or_ambiguous_secret(environ: dict[str, str]) -> None:
    """`V01` and `V1` would both be version 1, and the one listed last would win silently."""
    with pytest.raises(RuntimeError):
        from_env(environ)


def test_a_missing_version_is_its_own_error_the_routes_can_answer() -> None:
    with pytest.raises(UnknownSecretVersion):
        ServerSecrets({1: V1}).verifier_key(DEVICE, SALT, 3)


def test_the_pairing_address_is_the_documented_keyed_hash() -> None:
    """02-data-model.md 3.6: HMAC-SHA-256(HMAC-SHA-256(secret, label), the address), in hex,
    with the newest version: the database never sees an address it could read back."""
    key = hmac.new(V2, b"tamal/pairing-address/v1", hashlib.sha256).digest()
    expected = hmac.new(key, b"203.0.113.7", hashlib.sha256).hexdigest()
    both = ServerSecrets({1: V1, 2: V2})
    assert both.pairing_address("203.0.113.7") == expected
    assert both.pairing_address("203.0.113.8") != expected
    assert ServerSecrets({1: V1}).pairing_address("203.0.113.7") != expected


def test_a_typed_pairing_code_is_kept_as_a_keyed_hash_of_secret_v1() -> None:
    """#319: 40 bits under a plain SHA-256 fall to one GPU inside the code's 5 minutes, so the
    database keeps HMAC-SHA-256(HMAC-SHA-256(secret v1, label), code), hex. v1 for good: a
    rotation must not make a live code unfindable."""
    key = hmac.new(V1, b"tamal/pairing-typed-code/v1", hashlib.sha256).digest()
    expected = hmac.new(key, b"K7QM-4XD2", hashlib.sha256).hexdigest()
    assert ServerSecrets({1: V1}).typed_code_hash("K7QM-4XD2") == expected
    assert ServerSecrets({1: V1, 2: V2}).typed_code_hash("K7QM-4XD2") == expected
    assert expected != hashlib.sha256(b"K7QM-4XD2").hexdigest()
    assert ServerSecrets({1: V1}).typed_code_hash("K7QM-4XD3") != expected
    with pytest.raises(UnknownSecretVersion):
        ServerSecrets({2: V2}).typed_code_hash("K7QM-4XD2")


def test_the_pin_lookup_is_the_documented_hmac() -> None:
    location = uuid4()
    key = hmac.new(V1, b"tamal/pin-lookup/v1" + location.bytes, hashlib.sha256).digest()
    expected = hmac.new(key, b"4821", hashlib.sha256).digest()
    assert ServerSecrets({1: V1}).pin_lookup(location, "4821") == expected


def test_the_same_pin_gives_the_same_lookup_in_a_location_and_another_elsewhere() -> None:
    keys, here = ServerSecrets({1: V1, 2: V2}), uuid4()
    first = keys.pin_lookup(here, "4821")
    assert keys.pin_lookup(here, "4821") == first
    assert keys.pin_lookup(here, "4822") != first
    assert keys.pin_lookup(uuid4(), "4821") != first
    assert ServerSecrets({1: V2}).pin_lookup(here, "4821") != first
    assert len(first) == 32 and b"4821" not in first


def test_a_newer_secret_does_not_change_the_pin_lookup() -> None:
    here = uuid4()
    assert ServerSecrets({1: V1}).pin_lookup(here, "4821") == ServerSecrets(
        {1: V1, 2: V2}
    ).pin_lookup(here, "4821")
    with pytest.raises(UnknownSecretVersion):
        ServerSecrets({2: V2}).pin_lookup(here, "4821")
