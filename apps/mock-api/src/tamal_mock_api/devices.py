"""Pairing, devices and PIN sessions, as the mock keeps them (contract sections 5.7 and 5.8).

Real enough to build the pairing screens and the PIN login against:

- A pairing code a manager creates lives 10 minutes and pairs one device. The same device may
  ask again with the same code and gets the same answer. A wrong, an expired and a used code
  each have their own error, and after 5 failures in 10 minutes the caller waits (`429` with
  `Retry-After`).
- A paired device's token is `mock-device.<device id>`. Un-pairing it (`DELETE
  /v1/devices/{id}`) makes that token answer `401 device_revoked`.
- The snapshot's PIN verifiers are made for the device that asks, with its verifier key.

Kinder than the real thing, for a developer's sake:

- No token at all, or one the mock did not issue, is **the demo device** (the tablet of the
  demo's waiters). Its verifier key is public (`DEMO_VERIFIER_KEY`), and who did what on it is
  not checked.
- Three codes always answer the same: `482913` pairs any device, `000001` is expired,
  `000002` was used by another device.
- A paired device's token and key come from its id, so they survive a restart of the mock.
"""

import datetime as dt
import hashlib
import hmac
import secrets
from dataclasses import dataclass, field
from uuid import UUID

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import pin_session_permissions
from tamal_contracts.pos import PinSession
from tamal_mock_api import demo
from tamal_mock_api.kit import ApiError

CODE_MINUTES = 10
PAIRING_ATTEMPTS = 5
"""Failed tries at a pairing code allowed to one caller..."""
PAIRING_WINDOW = dt.timedelta(minutes=10)
"""...in this long. Then `429`, until the oldest failure is this old."""
STAFF_TOKEN_MINUTES = 10
"""How long the token of a PIN session works before the device asks for another."""
PIN_SESSION_MAX = dt.timedelta(hours=12)
PIN_FRESH = dt.timedelta(minutes=5)
"""A new PIN session must have started this close to the server's clock to get a token."""

ALWAYS_PAIRS, ALWAYS_EXPIRED, ALWAYS_USED = "482913", "000001", "000002"
DEMO_VERIFIER_KEY = hashlib.sha256(b"tamal mock: the demo device's verifier key").digest()
# Fixed and public: the app refuses to start outside development (app.require_development).
_MOCK_SECRET = b"tamal mock: not a secret"
_TOKEN = "mock-device."
_STAFF_TOKEN = "mock-staff."


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def _unauthenticated(message: str) -> ApiError:
    return ApiError(401, ErrorCode.unauthenticated, message, "Hay que entrar de nuevo.")


# The demo's people, their PINs and what the server keeps of them.
_PIN_SALT = {uid: demo.uid(f"salt:{key}").bytes for key, uid in demo.STAFF_KEYS.items()}
_PIN_KEY = {
    uid: pin.pin_key(demo.PINS[uid], _PIN_SALT[uid], pin.MIN_ITERATIONS) for uid in demo.PINS
}


def verifier_key_of(device_id: UUID) -> bytes:
    return hmac.new(_MOCK_SECRET, device_id.bytes, hashlib.sha256).digest()


def pos_staff(verifier_key: bytes) -> list[i.PosStaff]:
    """The staff as one device gets them: every verifier made with that device's key."""
    return [
        person.model_copy(
            update={
                "pin": i.PinVerifier(
                    digits=len(demo.PINS[person.id]),
                    iterations=pin.MIN_ITERATIONS,
                    salt_b64=pin.b64(_PIN_SALT[person.id]),
                    hash_b64=pin.b64(pin.verifier_hash(verifier_key, _PIN_KEY[person.id])),
                )
            }
        )
        for person in demo.POS_STAFF
    ]


def proof_keys(verifier_key: bytes) -> dict[UUID, bytes]:
    return {who: pin.proof_key(verifier_key, key) for who, key in _PIN_KEY.items()}


@dataclass(frozen=True, slots=True)
class Caller:
    """The device behind a request to `/v1/pos/*`."""

    device: i.Device
    verifier_key: bytes
    paired: bool
    """False: the demo device, for a request with no token of the mock's."""


@dataclass(slots=True)
class _Code:
    location_id: UUID
    expires_at: dt.datetime
    answer: i.PairResponse | None = None


@dataclass(slots=True)
class DeviceState:
    codes: dict[str, _Code] = field(default_factory=dict)
    paired: dict[UUID, i.Device] = field(default_factory=dict)
    revoked: set[UUID] = field(default_factory=set)
    failures: dict[str, list[dt.datetime]] = field(default_factory=dict)
    staff_sessions: dict[UUID, PinSession] = field(default_factory=dict)

    # Pairing codes ------------------------------------------------------------------------

    def new_code(self, location_id: UUID) -> i.PairingCode:
        code = ALWAYS_PAIRS
        while code in self.codes or code in (ALWAYS_PAIRS, ALWAYS_EXPIRED, ALWAYS_USED):
            code = f"{secrets.randbelow(1_000_000):06d}"
        expires = _now() + dt.timedelta(minutes=CODE_MINUTES)
        self.codes[code] = _Code(location_id, expires)
        return i.PairingCode(code=code, location_id=location_id, expires_at=expires)

    def _limited(self, caller: str) -> None:
        """Too many wrong codes from this caller: it waits, right code or not."""
        recent = [t for t in self.failures.get(caller, []) if _now() - t < PAIRING_WINDOW]
        self.failures[caller] = recent
        if len(recent) >= PAIRING_ATTEMPTS:
            wait = PAIRING_WINDOW - (_now() - recent[0])
            raise ApiError(
                429,
                ErrorCode.rate_limited,
                "too many wrong pairing codes: wait before trying again",
                "Demasiados intentos. Espera unos minutos.",
                headers={"Retry-After": str(max(1, int(wait.total_seconds())))},
            )

    def _failed(self, caller: str, code: ErrorCode, status: int, es: str) -> ApiError:
        self.failures.setdefault(caller, []).append(_now())
        return ApiError(status, code, f"the pairing code is not good: {code.value}", es)

    def _code(self, code: str, caller: str, device_id: UUID | None) -> _Code:
        """The code, if it can still pair `device_id` (None: anyone, for a look)."""
        self._limited(caller)
        if code == ALWAYS_PAIRS:
            return _Code(demo.LOC, _now() + dt.timedelta(minutes=CODE_MINUTES))
        entry = self.codes.get(code)
        if code == ALWAYS_EXPIRED or (entry is not None and entry.expires_at <= _now()):
            raise self._failed(
                caller, ErrorCode.pairing_code_expired, 410, "Ese código ya venció. Pide otro."
            )
        used_by = None if entry is None or entry.answer is None else entry.answer.device.id
        if code == ALWAYS_USED or (used_by is not None and used_by != device_id):
            raise self._failed(
                caller, ErrorCode.pairing_code_used, 409, "Ese código ya se usó. Pide otro."
            )
        if entry is None:
            raise self._failed(
                caller, ErrorCode.pairing_code_invalid, 404, "Ese código no es válido."
            )
        return entry

    def look_up(self, code: str, caller: str) -> i.PairingCodeInfo:
        entry = self._code(code, caller, None)
        return i.PairingCodeInfo(
            tenant=demo.TENANT,
            location=i.LocationRef(id=demo.LOC, name=demo.LOCATION.name),
            expires_at=entry.expires_at,
        )

    def pair(self, body: i.PairRequest, caller: str) -> i.PairResponse:
        entry = self._code(body.code, caller, body.device_id)
        if entry.answer is not None:  # the same device asks again: the same answer
            return entry.answer
        taken = {d.folio_prefix for d in [*demo.DEVICES, *self.paired.values()]}
        prefix = next(p for p in (*"CDEFGHJKLMNPQRSTUVWXYZ", f"X{len(taken)}") if p not in taken)
        device = i.Device(
            id=body.device_id,
            name=body.name,
            location_id=entry.location_id,
            platform=body.platform,
            app_version=body.app_version,
            folio_prefix=prefix,
            paired_at=_now(),
            paired_by=demo.MARISOL,
        )
        self.paired[device.id] = device
        self.revoked.discard(device.id)
        self.failures.pop(caller, None)
        answer = i.PairResponse(
            device=device,
            tenant=demo.TENANT,
            location=i.LocationRef(id=demo.LOC, name=demo.LOCATION.name),
            device_token=_TOKEN + str(device.id),
            verifier_key_b64=pin.b64(verifier_key_of(device.id)),
        )
        if body.code != ALWAYS_PAIRS:
            entry.answer = answer
        return answer

    # Devices ------------------------------------------------------------------------------

    def devices(self) -> list[i.Device]:
        when = _now()
        return [
            d.model_copy(update={"revoked_at": when}) if d.id in self.revoked else d
            for d in [*demo.DEVICES, *self.paired.values()]
        ]

    def revoke(self, device_id: UUID) -> None:
        if device_id not in {d.id for d in self.devices()}:
            raise ApiError(404, ErrorCode.not_found, "device not found", "No lo encontramos.")
        self.revoked.add(device_id)

    def caller(self, token: str | None) -> Caller:
        """Who is behind a request to `/v1/pos/*`."""
        if token is None or not token.startswith(_TOKEN):
            demo_device = next(d for d in demo.DEVICES if d.id == demo.DEVICE_2)
            return Caller(demo_device, DEMO_VERIFIER_KEY, paired=False)
        try:
            device_id = UUID(token.removeprefix(_TOKEN))
        except ValueError:
            raise _unauthenticated("not a device token") from None
        if device_id in self.revoked:
            raise ApiError(
                401,
                ErrorCode.device_revoked,
                "this device was un-paired",
                "Este dispositivo fue desvinculado. Hay que vincularlo de nuevo.",
            )
        device = self.paired.get(device_id) or i.Device(  # paired before the mock restarted
            id=device_id,
            name="Dispositivo",
            location_id=demo.LOC,
            platform=i.DevicePlatform.web,
            app_version="0.1.0",
            folio_prefix="Z",
            paired_at=_now(),
            paired_by=demo.MARISOL,
        )
        return Caller(device, verifier_key_of(device_id), paired=True)

    # PIN sessions -------------------------------------------------------------------------

    def staff_session(self, session: PinSession, caller: Caller) -> i.StaffSession:
        """The token of a PIN session, once its proof is checked: only a device where that
        person's PIN was typed could have made it."""
        known = self.staff_sessions.get(session.id)
        person = next((s for s in demo.STAFF if s.id == session.staff_id), None)
        key = proof_keys(caller.verifier_key).get(session.staff_id)
        message = pin.session_message(
            session.id, session.staff_id, session.device_id, session.started_at
        )
        if (
            person is None
            or key is None
            or session.device_id != caller.device.id
            or not pin.verify(key, message, session.proof)
        ):
            raise _unauthenticated("the PIN session's proof is not this person's on this device")
        age = _now() - session.started_at
        if known is None and abs(age) > PIN_FRESH:
            raise ApiError(
                401,
                ErrorCode.session_expired,
                "a PIN session gets its first token within minutes of the PIN",
                "Escribe tu PIN de nuevo.",
            )
        if age > PIN_SESSION_MAX:
            raise ApiError(
                401,
                ErrorCode.session_expired,
                "the PIN session is over",
                "Escribe tu PIN de nuevo.",
            )
        self.staff_sessions[session.id] = session
        return i.StaffSession(
            session_id=session.id,
            staff_id=person.id,
            token=_STAFF_TOKEN + str(session.id),
            expires_at=_now() + dt.timedelta(minutes=STAFF_TOKEN_MINUTES),
            permissions=pin_session_permissions(person.role),
        )

    def me(self, token: str) -> i.Me | None:
        """Who a PIN session's token is. None: not one of those tokens."""
        if not token.startswith(_STAFF_TOKEN):
            return None
        try:
            session = self.staff_sessions.get(UUID(token.removeprefix(_STAFF_TOKEN)))
        except ValueError:
            session = None
        if session is None or _now() - session.started_at > PIN_SESSION_MAX:
            raise ApiError(
                401,
                ErrorCode.session_expired,
                "the PIN session is over",
                "Escribe tu PIN de nuevo.",
            )
        if session.device_id in self.revoked:
            raise ApiError(
                401,
                ErrorCode.device_revoked,
                "this device was un-paired",
                "Dispositivo desvinculado.",
            )
        person = next(s for s in demo.STAFF if s.id == session.staff_id)
        return i.Me(
            session=i.SessionKind.pin,
            user=i.UserRef(id=person.id, name=person.display_name),
            tenant=demo.TENANT,
            role=person.role,
            permissions=pin_session_permissions(person.role),
            all_locations=False,
            locations=[i.LocationRef(id=demo.LOC, name=demo.LOCATION.name)],
            staff_id=person.id,
            device_id=session.device_id,
        )


DEVICES = DeviceState()
