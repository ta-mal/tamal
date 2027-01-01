"""Pairing, devices and PIN sessions, as the mock keeps them (contract sections 5.7 and 5.8).

Real enough to build the pairing screens and the PIN login against:

- A pairing QR a manager creates (a `tamal_pair_` token, named for one device) lives 5 minutes
  and pairs one device. The same device may ask again with the same code and the same retry
  secret and gets the same answer; another secret is `pairing_code_used`. A wrong, an expired
  and a used code each have their own error, and so does a device id paired to another
  location or still paired here (`device_id_taken`, which spends nothing). After 5 unknown
  tokens in 10 minutes the caller waits (`429` with `Retry-After`); expired and used ones are
  real tokens and do not count.
- A paired device's token is `mock-device.<device id>`. Un-pairing it (`DELETE
  /v1/devices/{id}`) makes that token answer `401 device_revoked`.
- The snapshot's PIN verifiers are made for the device that asks, with its verifier key.

Kinder than the real thing, for a developer's sake:

- No token at all, or one the mock did not issue, is **the demo device** (the tablet of the
  demo's waiters). Its verifier key is public (`DEMO_VERIFIER_KEY`), and who did what on it is
  not checked.
- Four tokens always answer the same, each `tamal_pair_` + a word padded with `_` to 43
  characters: `demo-always-pairs` pairs any device (one still paired too),
  `demo-always-expired` is expired,
  `demo-always-used` was used by another device, `demo-always-taken` answers
  `device_id_taken` to any device.
- A paired device's token and key come from its id, so they survive a restart of the mock.
"""

import datetime as dt
import hashlib
import hmac
import secrets
from dataclasses import dataclass, field
from uuid import UUID, uuid4

from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import pin_session_permissions
from tamal_contracts.pos import PinSession
from tamal_mock_api import demo
from tamal_mock_api.kit import ApiError
from tamal_mock_api.state import STATE

CODE_MINUTES = 5
PAIRING_ATTEMPTS = 5
"""Unknown pairing tokens allowed to one caller..."""
PAIRING_WINDOW = dt.timedelta(minutes=10)
"""...in this long. Then `429`, until the oldest failure is this old."""
PROOF_ATTEMPTS = 5
"""#2190: PIN proofs that do not check, per device and person..."""
PROOF_ATTEMPTS_ALL_DEVICES = 15
"""...and per person over all devices, so more paired tablets give no more guesses."""
_ANY_DEVICE = UUID(int=0)
PROOF_WINDOW = dt.timedelta(minutes=10)
"""...in this long. Then `429`, until the oldest is this old."""
STAFF_TOKEN_MINUTES = 10
"""How long the token of a PIN session works before the device asks for another."""
PIN_SESSION_MAX = dt.timedelta(hours=12)
PIN_FRESH = dt.timedelta(minutes=5)
"""A new PIN session must have started this close to the server's clock to get a token."""


def _typed_code() -> str:
    """`K7QM-4XD2`: 8 symbols (40 bits) the person types, drawn with `secrets`."""
    pick = [secrets.choice(i.PAIRING_TYPED_ALPHABET) for _ in range(8)]
    return "".join(pick[:4]) + "-" + "".join(pick[4:])


def _demo_token(word: str) -> str:
    return i.PAIRING_CODE_PREFIX + word.ljust(43, "_")


ALWAYS_PAIRS = _demo_token("demo-always-pairs")
ALWAYS_EXPIRED = _demo_token("demo-always-expired")
ALWAYS_USED = _demo_token("demo-always-used")
ALWAYS_TAKEN = _demo_token("demo-always-taken")
_FIXED = (ALWAYS_PAIRS, ALWAYS_EXPIRED, ALWAYS_USED, ALWAYS_TAKEN)
UNSAVED_SETTINGS_TOKEN = "mock-owner-unsaved-settings"
"""A user token whose restaurant never saved its settings (#305): it is the owner, and
`POST /v1/devices/pairing-codes` answers `422 settings_not_saved` until it `PATCH`es them."""
SETTINGS_NOT_SAVED = (
    "the restaurant's settings are not saved: save them before a device pairs",
    "Antes de vincular una tablet, guarda los ajustes del restaurante (IVA, motivos y propinas).",
)
UNSAVED_MANAGER_TOKEN = "mock-manager-unsaved-settings"
"""The same restaurant seen by its manager (#600): `devices.manage` but not `settings.manage`."""
SETTINGS_NOT_SAVED_ASK = (
    SETTINGS_NOT_SAVED[0],
    "Antes de vincular una tablet, el dueño o un administrador debe guardar los ajustes del "
    "restaurante (IVA, motivos y propinas).",
)
"""What a caller who may not save settings hears (#600): who can."""
DEMO_DEVICE_NAME = "Tablet de prueba"
"""The name a device paired with `ALWAYS_PAIRS` or `ALWAYS_TAKEN` gets."""
DEMO_VERIFIER_KEY = hashlib.sha256(b"tamal mock: the demo device's verifier key").digest()
# Fixed and public: the app refuses to start outside development (app.require_development).
_MOCK_SECRET = b"tamal mock: not a secret"
_TOKEN = "mock-device."
_STAFF_TOKEN = "mock-staff."


def _now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def is_pin_token(token: str) -> bool:
    """A token `POST /v1/pos/sessions` gives (or one shaped like it)."""
    return token.startswith(_STAFF_TOKEN)


def _unauthenticated(message: str) -> ApiError:
    return ApiError(401, ErrorCode.unauthenticated, message, "Hay que entrar de nuevo.")


def verifier_key_of(device_id: UUID) -> bytes:
    return hmac.new(_MOCK_SECRET, device_id.bytes, hashlib.sha256).digest()


# The people and their PINs are the team's (`roster.py`, #1764): the demo's four and whoever
# Personal added in the caller's scope.


def pos_staff(verifier_key: bytes, scope: str | None = None) -> list[i.PosStaff]:
    """The staff as one device gets them: every verifier made with that device's key."""
    return STATE.roster.pos_staff(verifier_key, scope)


def proof_keys(verifier_key: bytes, scope: str | None = None) -> dict[UUID, bytes]:
    return STATE.roster.proof_keys(verifier_key, scope)


@dataclass(frozen=True, slots=True)
class Caller:
    """The device behind a request to `/v1/pos/*`."""

    device: i.Device
    verifier_key: bytes
    paired: bool
    """False: the demo device, for a request with no token of the mock's."""
    scope: str | None = None
    """Mock only: the request's `X-Mock-Scope`, whose team the device sees (#1764)."""


@dataclass(slots=True)
class _Code:
    location_id: UUID
    expires_at: dt.datetime
    device_name: str
    id: UUID | None = None
    """#653: the QR's id, `Device.pairing_code_id` of what it pairs (a fresh one for each pairing
    with a fixed demo code)."""
    answer: i.PairResponse | None = None
    retry_secret: str = ""
    """The retry secret of the request that spent the code (contract 5.8, #321)."""
    scope: str | None = None
    """Mock only: the `X-Mock-Scope` of the caller that made the QR. Browser tests share one
    mock; a scoped list shows only the tablets of its own scope's QRs."""


@dataclass(slots=True)
class DeviceState:
    codes: dict[str, _Code] = field(default_factory=dict)
    paired: dict[UUID, i.Device] = field(default_factory=dict)
    revoked: set[UUID] = field(default_factory=set)
    renamed: dict[UUID, str] = field(default_factory=dict)
    seen: dict[UUID, dt.datetime] = field(default_factory=dict)
    """TM-635: when a device's token last worked on `/v1/pos/*` (the real API writes it at most
    once a minute; the mock keeps every call)."""
    failures: dict[str, list[dt.datetime]] = field(default_factory=dict)
    staff_sessions: dict[UUID, PinSession] = field(default_factory=dict)
    session_scopes: dict[UUID, str | None] = field(default_factory=dict)
    """#1764: the `X-Mock-Scope` of the device a PIN session's token was given to."""
    outbox: dict[UUID, tuple[int | None, dt.datetime]] = field(default_factory=dict)
    """#1927: each device's latest pull report of its outbox (`outbox_count`, when), emptied when
    a push begins, as the real server's `pos_device.outbox_*`."""
    device_scopes: dict[UUID, str | None] = field(default_factory=dict)
    """#1927: the `X-Mock-Scope` of a device's latest `/v1/pos/*` call, so a test's list of the
    location's tablets holds its own tablets alone (pairing with a fixed demo code has none)."""
    wrong_proofs: dict[tuple[UUID, UUID], list[dt.datetime]] = field(default_factory=dict)
    """#2190: when each (device, person) was sent a PIN proof that did not check."""

    # Wrong PIN proofs ---------------------------------------------------------------------

    def proof_gate(self, device_id: UUID, staff_id: UUID) -> None:
        """#2190: a device that sent `PROOF_ATTEMPTS` proofs that did not check for one person
        waits, right proof or not: a proof made from a guessed PIN is a guess at it, so this is
        the server's own limit on guessing, whatever the tablet's lock allows."""
        for key, limit in (
            ((device_id, staff_id), PROOF_ATTEMPTS),
            ((_ANY_DEVICE, staff_id), PROOF_ATTEMPTS_ALL_DEVICES),
        ):
            recent = [t for t in self.wrong_proofs.get(key, []) if _now() - t < PROOF_WINDOW]
            self.wrong_proofs[key] = recent
            if len(recent) >= limit:
                wait = PROOF_WINDOW - (_now() - recent[0])
                raise ApiError(
                    429,
                    ErrorCode.rate_limited,
                    "too many PIN proofs that do not check: wait before trying again",
                    "Demasiados intentos. Espera unos minutos.",
                    headers={"Retry-After": str(max(1, int(wait.total_seconds())))},
                )

    def proof_failed(self, device_id: UUID, staff_id: UUID) -> None:
        """Only for a person the server knows (a made-up id is never kept).

        TODO: #2192 count a push's proof that does not check; prune old entries."""
        for key in ((device_id, staff_id), (_ANY_DEVICE, staff_id)):
            self.wrong_proofs.setdefault(key, []).append(_now())

    # Pairing codes ------------------------------------------------------------------------

    def new_code(self, body: i.PairingCodeCreate, scope: str | None = None) -> i.PairingCode:
        typed = body.way is i.PairingWay.typed
        code = ALWAYS_PAIRS
        while code in self.codes or code in _FIXED:
            code = _typed_code() if typed else i.PAIRING_CODE_PREFIX + secrets.token_urlsafe(32)
        now = _now()
        for earlier in self.codes.values():  # #624: "Nuevo QR" ends the unused QR before it
            if (
                earlier.answer is None
                and earlier.location_id == body.location_id
                and earlier.device_name == body.device_name
                and earlier.expires_at > now
            ):
                earlier.expires_at = now
        expires = now + dt.timedelta(minutes=CODE_MINUTES)
        code_id = uuid4()
        self.codes[code] = _Code(
            body.location_id, expires, body.device_name, id=code_id, scope=scope
        )
        return i.PairingCode(
            id=code_id,
            way=body.way,
            code=code,
            qr_text=None if typed else i.PAIRING_QR_PREFIX + code,
            location_id=body.location_id,
            expires_at=expires,
        )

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

    @staticmethod
    def _refused(code: ErrorCode, status: int, es: str) -> ApiError:
        return ApiError(status, code, f"the pairing code is not good: {code.value}", es)

    def _code(self, code: str, caller: str, device_id: UUID | None) -> _Code:
        """The code, if it can still pair `device_id` (None: anyone, for a look). Only an
        unknown token counts towards the caller's limit: an expired or used one was real."""
        self._limited(caller)
        if code in (ALWAYS_PAIRS, ALWAYS_TAKEN):
            return _Code(
                demo.LOC,
                _now() + dt.timedelta(minutes=CODE_MINUTES),
                DEMO_DEVICE_NAME,
                id=uuid4(),
            )
        entry = self.codes.get(code)
        if code == ALWAYS_EXPIRED or (entry is not None and entry.expires_at <= _now()):
            raise self._refused(
                ErrorCode.pairing_code_expired, 410, "Ese código ya venció. Pide otro."
            )
        used_by = None if entry is None or entry.answer is None else entry.answer.device.id
        if code == ALWAYS_USED or (used_by is not None and used_by != device_id):
            raise self._refused(
                ErrorCode.pairing_code_used, 409, "Ese código ya se usó. Pide otro."
            )
        if entry is None:
            self.failures.setdefault(caller, []).append(_now())
            raise self._refused(
                ErrorCode.pairing_code_invalid,
                404,
                "Ese código no es válido. Pide otro al gerente.",
            )
        return entry

    def _device_id_free(self, code: str, device_id: UUID, location_id: UUID) -> None:
        """A device id stays with the place it was first paired to (#274), and a new QR never
        takes over a device still paired here (#321: device ids are not secret; a QR adds a
        device). Spends nothing: the device makes a new id and tries again with the same code.
        `ALWAYS_PAIRS` is kinder: it pairs any device of the demo location again."""
        place = {d.id: d.location_id for d in [*demo.DEVICES, *self.paired.values()]}.get(device_id)
        still_paired_here = (
            place == location_id and device_id not in self.revoked and code != ALWAYS_PAIRS
        )
        if (
            code == ALWAYS_TAKEN
            or (place is not None and place != location_id)
            or still_paired_here
        ):
            raise ApiError(
                409,
                ErrorCode.device_id_taken,
                "this device id is already paired, here or at another location or restaurant",
                "Esta tablet ya estaba vinculada. Intenta de nuevo.",
            )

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
            # Un-paired meanwhile: the stored token is dead, so the code is spent (as the real
            # `app.pair_device` answers `used` for a revoked device).
            dead = entry.answer.device.id in self.revoked
            # Paired again with another code since: this one is spent for it too (#678).
            now_of = self.paired.get(entry.answer.device.id)
            dead = dead or now_of is None or now_of.pairing_code_id != entry.id
            if dead or not hmac.compare_digest(entry.retry_secret, body.retry_secret):
                # the device id is not secret: without the first request's secret, this is
                # someone else (#321)
                raise self._refused(
                    ErrorCode.pairing_code_used, 409, "Ese código ya se usó. Pide otro."
                )
            return entry.answer
        self._device_id_free(body.code, body.device_id, entry.location_id)
        taken = {d.folio_prefix for d in [*demo.DEVICES, *self.paired.values()]}
        spare = (f"X{n}" for n in range(len(taken), len(taken) + len(taken) + 1))
        prefix = next(p for p in (*"CDEFGHJKLMNPQRSTUVWXYZ", *spare) if p not in taken)
        device = i.Device(
            id=body.device_id,
            name=entry.device_name,  # named on the manager's phone; `body.name` is ignored
            location_id=entry.location_id,
            platform=body.platform,
            app_version=body.app_version,
            folio_prefix=prefix,
            paired_at=_now(),
            paired_by=demo.MARISOL,
            pairing_code_id=entry.id,
        )
        self.paired[device.id] = device
        self.revoked.discard(device.id)
        self.renamed.pop(device.id, None)  # paired again: the name of the new code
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
            entry.retry_secret = body.retry_secret
        return answer

    # Devices ------------------------------------------------------------------------------

    def devices(self) -> list[i.Device]:
        when = _now()
        named = [
            d.model_copy(update={"name": self.renamed[d.id]}) if d.id in self.renamed else d
            for d in [*demo.DEVICES, *self.paired.values()]
        ]
        named = [
            d.model_copy(update={"last_seen_at": self.seen[d.id]}) if d.id in self.seen else d
            for d in named
        ]
        return [
            d.model_copy(update={"revoked_at": when}) if d.id in self.revoked else d for d in named
        ]

    def devices_in(self, scope: str | None) -> list[i.Device]:
        """The list for one scope: only the tablets its own QRs paired (demo tablets and tablets
        of unscoped QRs are left out). No scope: every device."""
        if scope is None:
            return self.devices()
        mine = {c.id for c in self.codes.values() if c.scope == scope and c.id is not None}
        return [d for d in self.devices() if d.pairing_code_id in mine]

    def rename(self, device_id: UUID, name: str) -> i.Device:
        """#325: a name is cosmetic, so the last write wins; an un-paired device can be renamed."""
        found = next((d for d in self.devices() if d.id == device_id), None)
        if found is None:
            raise ApiError(404, ErrorCode.not_found, "device not found", "No lo encontramos.")
        self.renamed[device_id] = name
        return found.model_copy(update={"name": name})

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
        self.seen[device_id] = _now()
        return Caller(device, verifier_key_of(device_id), paired=True)

    # PIN sessions -------------------------------------------------------------------------

    def staff_session(self, session: PinSession, caller: Caller) -> i.StaffSession:
        """The token of a PIN session, once its proof is checked: only a device where that
        person's PIN was typed could have made it."""
        known = self.staff_sessions.get(session.id)
        # #1764: only a member of the team now: a person given up gets no token, at once
        person = STATE.roster.member(caller.scope, session.staff_id)
        key = proof_keys(caller.verifier_key, caller.scope).get(session.staff_id)
        message = pin.session_message(
            session.id, session.staff_id, session.device_id, session.started_at
        )
        if person is not None and key is not None:
            self.proof_gate(caller.device.id, session.staff_id)  # #2190
        if (
            person is None
            or key is None
            or session.device_id != caller.device.id
            or not pin.verify(key, message, session.proof)
        ):
            if person is not None and key is not None:
                self.proof_failed(caller.device.id, session.staff_id)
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
        self.session_scopes[session.id] = caller.scope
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
        # #1764: read again on every call, as the real token check does: given up, it is over
        person = STATE.roster.member(self.session_scopes.get(session.id), session.staff_id)
        if person is None:
            raise _unauthenticated("this person may no longer enter by PIN")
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
