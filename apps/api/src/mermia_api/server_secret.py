"""The server secret: what turns the database's salts and sealed values back into the keys the
backend needs (docs/tamal/02-data-model.md section 3.6). It is never in the database.

    verifier key = HMAC-SHA-256(secret vN, "tamal/verifier-key/v1" + device id + verifier_key_salt)
    sealed pin key = version byte + 12-byte nonce + AES-256-GCM(pin key) under
                     HMAC-SHA-256(secret vN, "tamal/pin-key-seal/v1"),
                     with tenant id + staff id as associated data: 61 bytes

The secret has versions. Each is 32 random bytes, base64, in the host's secret store as
`TAMAL_SERVER_SECRET_V<n>` (n from 1 to 255). The newest seals new pin keys; an old one is kept
while a device paired under it, or a pin key sealed with it, exists. A missing or malformed
secret raises RuntimeError: the POS routes then answer 500 and read or store nothing.

    pin lookup = HMAC-SHA-256(HMAC-SHA-256(secret v1, "tamal/pin-lookup/v1" + location id), PIN)

`PUT /v1/staff/{id}/pin` and `POST /v1/staff` (#157) seal with `seal_pin_key` and write
`staff_location.pin_lookup` with `pin_lookup`: the same PIN gives the same value in the same
location, so the unique index finds two active people with one PIN. The lookup uses secret v1
for good (a newer version would make the same PIN differ from the lookups already stored, and
two people could then share one), so v1 must stay in the secret store; a missing v1 raises
UnknownSecretVersion. Pairing (#141, `v1/devices.py`)
answers `verifier_key(...)` as `PairResponse.verifier_key_b64` and counts wrong codes under
`pairing_address(...)`.
"""

import base64
import binascii
import hashlib
import hmac
import logging
import os
import re
import secrets
from collections.abc import Mapping
from functools import cache
from uuid import UUID

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from mermia_api.pos.push_store import PushDevice
from tamal_contracts import pin

log = logging.getLogger(__name__)

SECRET_BYTES = 32
NONCE_BYTES = 12
_TAG_BYTES = 16
SEALED_BYTES = 1 + NONCE_BYTES + pin.KEY_BYTES + _TAG_BYTES
ENV_PREFIX = "TAMAL_SERVER_SECRET_V"
# No leading zero: `V01` and `V1` would both be version 1, and the one listed last would win.
_ENV_NAME = re.compile(r"TAMAL_SERVER_SECRET_V([1-9][0-9]{0,2})")
_VERIFIER_KEY_LABEL = b"tamal/verifier-key/v1"
_SEAL_LABEL = b"tamal/pin-key-seal/v1"
_PAIRING_ADDRESS_LABEL = b"tamal/pairing-address/v1"
_TYPED_CODE_LABEL = b"tamal/pairing-typed-code/v1"
_PIN_LOOKUP_LABEL = b"tamal/pin-lookup/v1"
_PIN_FINGERPRINT_LABEL = b"tamal/pin-idempotency/v1"
PIN_LOOKUP_VERSION = 1


class UnknownSecretVersion(LookupError):
    """A device was paired, or a pin key sealed, under a version the server no longer holds."""


class ServerSecrets:
    """Every version of the secret the backend holds."""

    def __init__(self, versions: Mapping[int, bytes]) -> None:
        if not versions:
            raise RuntimeError(f"no server secret: set {ENV_PREFIX}1 (32 random bytes, base64)")
        for version, secret in versions.items():
            if not 1 <= version <= 255:
                raise RuntimeError(f"a server secret version is 1 to 255, not {version}")
            if len(secret) != SECRET_BYTES:
                raise RuntimeError(f"server secret v{version} is not {SECRET_BYTES} bytes")
        self._versions = dict(versions)
        self.current = max(self._versions)

    def _secret(self, version: int) -> bytes:
        try:
            return self._versions[version]
        except KeyError:
            raise UnknownSecretVersion(f"no server secret of version {version}") from None

    def verifier_key(self, device_id: UUID, salt: bytes, version: int) -> bytes:
        """The device's verifier key (`PairResponse.verifier_key_b64`)."""
        message = _VERIFIER_KEY_LABEL + device_id.bytes + salt
        return hmac.new(self._secret(version), message, hashlib.sha256).digest()

    def pairing_address(self, address: str) -> str:
        """What `device_pairing_failure.address` keeps of a caller's network address: a keyed
        hash with the newest version, in hex. A new version starts every count afresh."""
        key = hmac.new(self._secret(self.current), _PAIRING_ADDRESS_LABEL, hashlib.sha256)
        return hmac.new(key.digest(), address.encode("utf-8"), hashlib.sha256).hexdigest()

    def typed_code_hash(self, code: str) -> str:
        """What `device_pairing_code.code_hash` keeps of a typed pairing code (#319): a keyed
        hash (hex) with secret v1 for good, so a rotation never loses a live code. A typed code
        has 40 bits, which a plain SHA-256 would give back to one GPU within its 5 minutes."""
        key = hmac.new(self._secret(PIN_LOOKUP_VERSION), _TYPED_CODE_LABEL, hashlib.sha256).digest()
        return hmac.new(key, code.encode("ascii"), hashlib.sha256).hexdigest()

    def pin_lookup(self, location_id: UUID, pin_digits: str) -> bytes:
        """What `staff_location.pin_lookup` keeps of a PIN at one location (never the PIN)."""
        key = hmac.new(
            self._secret(PIN_LOOKUP_VERSION), _PIN_LOOKUP_LABEL + location_id.bytes, hashlib.sha256
        ).digest()
        return hmac.new(key, pin_digits.encode("ascii"), hashlib.sha256).digest()

    def pin_fingerprint(self, pin_digits: str) -> str:
        """What an Idempotency-Key's fingerprint sees of a PIN: a keyed hash (hex) with its own
        label and secret version 1 for good (a rotation must not turn a retry into a conflict): the
        stored value tests no guess without the secret."""
        key = hmac.new(
            self._secret(PIN_LOOKUP_VERSION), _PIN_FINGERPRINT_LABEL, hashlib.sha256
        ).digest()
        return hmac.new(key, pin_digits.encode("ascii"), hashlib.sha256).hexdigest()

    def _seal_key(self, version: int) -> AESGCM:
        return AESGCM(hmac.new(self._secret(version), _SEAL_LABEL, hashlib.sha256).digest())

    def seal_pin_key(self, tenant_id: UUID, staff_id: UUID, key: bytes) -> bytes:
        """What `staff.pin_key_sealed` keeps of a person's pin key, with the newest version."""
        if len(key) != pin.KEY_BYTES:
            raise ValueError(f"a pin key is {pin.KEY_BYTES} bytes")
        nonce = secrets.token_bytes(NONCE_BYTES)
        box = self._seal_key(self.current).encrypt(nonce, key, tenant_id.bytes + staff_id.bytes)
        return bytes([self.current]) + nonce + box

    def open_pin_key(self, tenant_id: UUID, staff_id: UUID, sealed: bytes) -> bytes | None:
        """The pin key, or None when it does not open: another person's or tenant's, changed,
        of a version the server lacks, or not a sealed key at all."""
        if len(sealed) != SEALED_BYTES or sealed[0] not in self._versions:
            return None
        nonce, box = sealed[1 : 1 + NONCE_BYTES], sealed[1 + NONCE_BYTES :]
        try:
            return self._seal_key(sealed[0]).decrypt(nonce, box, tenant_id.bytes + staff_id.bytes)
        except InvalidTag:
            return None

    def proof_keys(self, device: PushDevice, sealed: Mapping[UUID, bytes]) -> dict[UUID, bytes]:
        """`push_apply.ProofKeySource`: each person's proof key on the pushing device. A person
        whose key does not open is left out, so their work is flagged `identity_unverified`."""
        verifier_key = self.verifier_key(
            device.device_id, device.verifier_key_salt, device.verifier_key_version
        )
        keys: dict[UUID, bytes] = {}
        for staff_id, box in sealed.items():
            key = self.open_pin_key(device.tenant_id, staff_id, box)
            if key is None:
                log.warning("pos: the sealed pin key of staff %s does not open", staff_id)
                continue
            keys[staff_id] = pin.proof_key(verifier_key, key)
        return keys


def from_env(environ: Mapping[str, str]) -> ServerSecrets:
    versions: dict[int, bytes] = {}
    for name, value in environ.items():
        if not name.startswith(ENV_PREFIX):
            continue
        match = _ENV_NAME.fullmatch(name)
        if match is None:
            raise RuntimeError(
                f"{name}: a version is a number from 1 to 255, without leading zeros"
            )
        try:
            versions[int(match.group(1))] = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError):
            raise RuntimeError(f"{name} is not base64") from None
    return ServerSecrets(versions)


@cache
def server_secrets() -> ServerSecrets:
    """The process's secrets, read once from the environment."""
    return from_env(os.environ)
