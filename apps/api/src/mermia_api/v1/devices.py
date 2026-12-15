"""TM-141: pairing a device by scanning a QR (docs/tamal/03-api-contract.md section 5.8).

- `POST /v1/devices/pairing-codes`: an owner, admin or manager, on an account session, makes a
  one-time token for a location in their scope (`app.create_pairing_code`). The database keeps
  its SHA-256 and the device's name; the answer is the only place the token ever is. No
  `Idempotency-Key`: the skeleton's replay would store the answer, token and all, and a retry
  costs only a second QR, which expires on its own. The audit row names the location and the
  device, never the token.
- `POST /v1/devices/pairing-codes/lookup` and `POST /v1/devices/pair`: no login, the code is the
  credential. In this order, before any connection: the body's shape (a code that is not a
  Tamal pairing token is `422` and never counted), the server secret (none: `500`, nothing read
  or spent, #295). Then one transaction as `service_role` through the POS connection cap,
  inside the few connections pairing shares whatever the address (#594, `pairing_slots`), one
  request at a time and a budget a minute per network (#598, #603):
  `app.pairing_code_lookup` / `app.pair_device` take the address's wait (#272), and the tenant
  and location from the code's row, never from the body. The outcome is a value, so a counted
  unknown code commits with its answer (`404`); the address is a keyed hash, and the
  token and its hash never reach a log.
- A blank device name or app version, a longer one, or a missing retry secret is `422` from the
  contract's models (v0.7). The database keeps only the retry secret's SHA-256, and a repeat
  with the same `device_id` but another secret is `409 pairing_code_used` with its own log line
  (#321). Answers that carry a token or a verifier key are `Cache-Control: no-store`.
- Words: the mock's (`tamal_mock_api.devices`), exactly; a test compares them.
"""

import logging
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, contextmanager
from functools import partial
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response
from psycopg.rows import dict_row

from mermia_api.pos import sales_rules
from mermia_api.server_secret import ServerSecrets, UnknownSecretVersion
from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.permissions import Permission as P

from . import pairing_slots
from .caller_address import caller_address
from .core import perm
from .errors import ApiError, forbidden, not_found, request_id, unavailable
from .pos_device import (
    BACKEND_ROLE,
    Conn,
    PosDevice,
    PosSecrets,
    code_hash,
    new_device_token,
    new_pairing_token,
    new_typed_code,
    paired,
    pos_secrets,
    secret_version_missing,
    token_hash,
)
from .pos_strangers import address_key
from .session import UserSession
from .writes import audit

log = logging.getLogger(__name__)

router = APIRouter()


def _lazy_pos_secrets() -> Callable[[], ServerSecrets]:
    """The server secret only when asked for: a QR needs none (a typed code does, #319)."""
    return pos_secrets


LazyPosSecrets = Annotated[Callable[[], ServerSecrets], Depends(_lazy_pos_secrets)]

TAG = "Staff and devices"
RETRY_AFTER = 2
SETTINGS_NOT_SAVED_EN = "the restaurant's settings are not saved: save them before a device pairs"
SETTINGS_NOT_SAVED_ES = (
    "Antes de vincular una tablet, guarda los ajustes del restaurante (IVA, motivos y propinas)."
)
SETTINGS_NOT_SAVED_ASK_ES = (
    "Antes de vincular una tablet, el dueño o un administrador debe guardar los ajustes del "
    "restaurante (IVA, motivos y propinas)."
)
"""For a caller without `settings.manage` (a manager), who cannot save them (#600)."""
CREATE_TRIES = 3
"""Draws of a new token when one is already stored: with 256 bits, never more than one."""
_BUSY = (
    psycopg.errors.LockNotAvailable,
    psycopg.errors.QueryCanceled,
    psycopg.errors.DeadlockDetected,
    psycopg.errors.SerializationFailure,
)

Connect = Callable[[], AbstractContextManager[Conn]]


def pairing_connect(request: Request) -> Connect:
    """Opens the POS connection only when called: after the body and the secret are checked
    (a dependency that opened it would run before FastAPI validates the body). Inside the
    pairing share (#594, `pairing_slots`): a flood from many addresses never takes the whole
    POS cap, and a request past the share opens nothing. One request at a time per network,
    within its budget a minute (#598, #603; IPv6 per /48, `pairing_slots.network_key`)."""
    return partial(contextmanager(pairing_slots.pairing_connection), caller_address(request))


PairingConnect = Annotated[Connect, Depends(pairing_connect)]


# Errors, in the mock's words ---------------------------------------------------------------------


def _refused(code: ErrorCode, status: int, es: str) -> ApiError:
    return ApiError(status, code, f"the pairing code is not good: {code.value}", es)


def _wait(seconds: int) -> ApiError:
    return ApiError(
        429,
        ErrorCode.rate_limited,
        "too many wrong pairing codes: wait before trying again",
        "Demasiados intentos. Espera unos minutos.",
        headers={"Retry-After": str(max(1, seconds))},
    )


_REFUSALS = {
    "invalid": (
        ErrorCode.pairing_code_invalid,
        404,
        "Ese código no es válido. Pide otro al gerente.",
    ),
    "expired": (ErrorCode.pairing_code_expired, 410, "Ese código ya venció. Pide otro."),
    "used": (ErrorCode.pairing_code_used, 409, "Ese código ya se usó. Pide otro."),
}


def _never_cached(response: Response) -> None:
    """An answer that carries a pairing token, a device token or a verifier key: no proxy or
    WebView cache may keep it."""
    response.headers["Cache-Control"] = "no-store"


def _taken() -> ApiError:
    """Spends and counts nothing: the app makes a new device id and pairs with the same code.
    Also for a device of the code's location that is still paired: a QR adds a device, it never
    takes over a working one (device ids are not secret)."""
    return ApiError(
        409,
        ErrorCode.device_id_taken,
        "this device id is already paired, here or at another location or restaurant",
        "Esta tablet ya estaba vinculada. Intenta de nuevo.",
    )


def _refusal(outcome: str, retry_after: int, address: str, route: str) -> ApiError:
    """The answer to an outcome that is not a pairing, with its log line."""
    if outcome == "wait":
        log.warning(
            "pairing.held_back address=%s retry_after=%d route=%s", address, retry_after, route
        )
        return _wait(retry_after)
    if outcome == "invalid":
        log.warning("pairing.code_unknown address=%s outcome=invalid route=%s", address, route)
    if outcome == "device_id_taken":
        return _taken()
    if outcome == "retry_refused":
        # the code's own device id, without the retry secret that spent the code: someone with
        # the QR and a device id read off an order (#321). The app hears `used`.
        log.warning("pairing.retry_refused address=%s route=%s", address, route)
        outcome = "used"
    code, status, es = _REFUSALS[outcome]
    return _refused(code, status, es)


_PAIRING_ERRORS: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`pairing_code_invalid`: no such code."},
    409: {"model": ErrorResponse, "description": "`pairing_code_used`: another device used it."},
    410: {"model": ErrorResponse, "description": "`pairing_code_expired`: ask for a new one."},
    429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After` seconds."},
}
_PAIR_ERRORS: dict[int | str, dict[str, Any]] = {
    **_PAIRING_ERRORS,
    409: {
        "model": ErrorResponse,
        "description": "`pairing_code_used`: another device used it (or the same `device_id` "
        "with another `retry_secret`). `device_id_taken`: this device id is already paired, "
        "at another location or restaurant or still here; make a new id and try again with "
        "the same code, which is not spent.",
    },
}


# Creating a pairing QR ---------------------------------------------------------------------------


@router.post(
    "/devices/pairing-codes",
    tags=[TAG],
    status_code=201,
    summary="Create a pairing QR for a new device",
    responses={
        422: {
            "model": ErrorResponse,
            "description": "`settings_not_saved`: the restaurant's settings are not saved yet "
            "(save them with `PATCH /v1/settings` first). `validation_error`: a bad body.",
        }
    },
    **perm(P.devices_manage),
)
def create_pairing_code(
    body: i.PairingCodeCreate, s: UserSession, response: Response, lazy: LazyPosSecrets
) -> i.PairingCode:
    """A one-time token for the manager's phone to draw as a QR (`qr_text`), good for 5
    minutes and for one device, which gets the name chosen here. With `way` `typed` (#319) it
    is a short code to type on a register with no camera, kept as a keyed hash, and `qr_text`
    is null. It ends the caller's earlier unused code for the same location and device name
    (#624)."""
    s.require(P.devices_manage)
    typed = body.way is i.PairingWay.typed
    # Only a typed code needs the server secret: a QR token is a plain hash, and a caller who
    # may not make codes is refused before any secret is read.
    secrets = lazy() if typed else None
    for _ in range(CREATE_TRIES):
        code = new_typed_code() if typed else new_pairing_token()
        try:
            row = s.conn.execute(
                "select code_id, code_expires_at from app.create_pairing_code(%s, %s, %s)",
                (body.location_id, code_hash(code, secrets), body.device_name),
            ).fetchone()
        except psycopg.errors.InsufficientPrivilege:
            raise forbidden() from None
        except psycopg.errors.NoDataFound:
            raise not_found("location") from None
        except psycopg.errors.RaiseException as exc:
            if exc.diag.message_primary != "settings_not_saved":
                raise
            # TM-305: the mock's words (tamal_mock_api.devices.SETTINGS_NOT_SAVED), exactly
            can_save = P.settings_manage in s.caller.permissions
            words_es = SETTINGS_NOT_SAVED_ES if can_save else SETTINGS_NOT_SAVED_ASK_ES
            raise ApiError(
                422, ErrorCode.settings_not_saved, SETTINGS_NOT_SAVED_EN, words_es
            ) from None
        if row is not None and row[0] is not None:
            break
    else:
        raise RuntimeError("could not draw a pairing token that is not already stored")
    audit(s, "device.pairing_code_created", "device_pairing_code", row[0], after=body)
    _never_cached(response)
    return i.PairingCode(
        id=row[0],
        way=body.way,
        code=code,
        qr_text=None if typed else i.PAIRING_QR_PREFIX + code,
        location_id=body.location_id,
        expires_at=row[1],
    )


# Looking a code up and pairing -------------------------------------------------------------------


def _address(request: Request, secrets: ServerSecrets) -> str:
    # The caller's own address behind Render's and Cloudflare's hops (#508), one it cannot choose
    # even when it sends from Cloudflare's ranges (#583): each restaurant has its own budget.
    # #843: IPv6 per /48 (one site's: its 65,536 /64s are in it), so a caller cannot get a fresh
    # budget of wrong codes from each /64 it holds; an IPv4 address on its own, an IPv4-mapped
    # one as IPv4. Same site key as the pairing connection share (`pairing_slots.network_key`).
    # #949: inside the /48 each /64 has its own budget of five and the /48 a ceiling of fifty
    # (`app.pairing_wait`), so a neighbour needs fifty wrong codes, not five, to hold the /48 back.
    # The answer is "<site>:<caller>" (two keyed hashes), or one hash with no site above it.
    # TODO: #958 the request limit of `pairing_slots` still counts per /48, so a neighbour can
    # hold a restaurant back with requests alone
    # TODO: #947 show the manager which device paired with a code (the other half of #843)
    host = caller_address(request)
    site = secrets.pairing_address(pairing_slots.network_key(host))
    caller = secrets.pairing_address(address_key(host))
    return site if caller == site else f"{site}:{caller}"


@contextmanager
def _transaction(connect: Connect) -> Iterator[psycopg.Cursor[dict[str, Any]]]:
    """One short transaction as the backend; a lock or time limit wrote nothing: `503`."""
    try:
        with connect() as conn, conn.transaction():
            conn.execute(f"set local role {BACKEND_ROLE}")
            conn.execute("set local lock_timeout = '5s'")
            conn.execute("set local statement_timeout = '10s'")
            with conn.cursor(row_factory=dict_row) as cur:
                yield cur
    except _BUSY:
        log.warning("pairing: the database is busy, answered 503", exc_info=True)
        raise unavailable(RETRY_AFTER) from None


@router.post(
    "/devices/pairing-codes/lookup",
    tags=[TAG],
    summary="See what a pairing code is for, without spending it",
    description="No login. Answers the restaurant and the location the code pairs a device "
    "to, so the device can show them (and refuse the wrong location) before it pairs. Counts "
    "towards the same limit of wrong codes as pairing.",
    responses=_PAIRING_ERRORS,
)
def look_up_pairing_code(
    body: i.PairingCodeLookup,
    request: Request,
    response: Response,
    secrets: PosSecrets,
    connect: PairingConnect,
) -> i.PairingCodeInfo:
    address = _address(request, secrets)
    with _transaction(connect) as cur:
        row = cur.execute(
            "select * from app.pairing_code_lookup(%s, %s)",
            (code_hash(body.code, secrets), address),
        ).fetchone()
    assert row is not None
    if row["outcome"] != "ok":
        raise _refusal(row["outcome"], row["retry_after"], address, "lookup")
    _never_cached(response)
    return i.PairingCodeInfo(
        tenant=i.TenantRef(id=row["tenant_id"], name=row["tenant_name"]),
        location=i.LocationRef(id=row["location_id"], name=row["location_name"]),
        expires_at=row["expires_at"],
    )


@router.post(
    "/devices/pair",
    tags=[TAG],
    status_code=201,
    summary="Trade a pairing code for a device token",
    description="No login: the code, scanned from the manager's QR or typed on a register with "
    "no camera, is the credential. It "
    "pairs one device, which gets the name chosen with the code, and expires in 5 minutes. "
    "Safe to repeat: the same code from the same `device_id` with the same `retry_secret` "
    "pairs it again until the code expires, with a new token and the same verifier key, so a "
    "lost answer does not spend the code. After 5 unknown codes in 10 minutes the caller gets "
    "`429` with `Retry-After`.",
    responses=_PAIR_ERRORS,
)
def pair_device(
    body: i.PairRequest,
    request: Request,
    response: Response,
    secrets: PosSecrets,
    connect: PairingConnect,
    tasks: BackgroundTasks,
) -> i.PairResponse:
    address = _address(request, secrets)
    token = new_device_token()
    with _transaction(connect) as cur:
        row = cur.execute(
            """select * from app.pair_device(%s, %s, %s, %s::app.device_platform, %s, %s,
                                             %s::smallint, %s, %s)""",
            (
                code_hash(body.code, secrets),
                address,
                body.device_id,
                body.platform.value,
                body.app_version,
                token_hash(token),
                secrets.current,
                request_id(request),
                token_hash(body.retry_secret),
            ),
        ).fetchone()
        assert row is not None
        if row["outcome"] == "paired":
            # #653: the QR this device was paired with (set when the code was spent); #678: in
            # the tenant the pairing answered, as the rename route reads it
            qr_row = cur.execute(
                "select pairing_code_id from public.pos_device where tenant_id = %s and id = %s",
                (row["tenant_id"], body.device_id),
            ).fetchone()
            pairing_code_id = None if qr_row is None else qr_row["pairing_code_id"]
            device = PosDevice(
                id=body.device_id,
                tenant_id=row["tenant_id"],
                location_id=row["location_id"],
                verifier_key_salt=bytes(row["verifier_key_salt"]),
                verifier_key_version=row["verifier_key_version"],
            )
            try:  # inside the transaction: without the key nothing is spent
                key = secrets.verifier_key(
                    device.id, device.verifier_key_salt, device.verifier_key_version
                )
            except UnknownSecretVersion:
                raise secret_version_missing(device) from None
            # #312: under `autostart` a location's first tablet starts its POS sales counting;
            # as with a person's move (TM-314), the location's re-count runs after the commit,
            # on one of the POS connections (#599).
            started = sales_rules.start_on_pairing(
                cur.connection, device.tenant_id, device.location_id
            )
            if started is not None:
                tasks.add_task(
                    pairing_slots.recount_after_pairing, device.tenant_id, device.location_id
                )
    if row["outcome"] != "paired":
        raise _refusal(row["outcome"], row["retry_after"], address, "pair")
    # stored: known here from its first request (#335), never a refused one (#594); a repeat of
    # the same pairing replaces the device's earlier token (#599)
    paired(token, body.device_id)
    _never_cached(response)
    return i.PairResponse(
        device=i.Device(
            id=body.device_id,
            name=row["device_name"],
            location_id=row["location_id"],
            platform=body.platform,
            app_version=body.app_version,
            folio_prefix=row["folio_prefix"],
            paired_at=row["paired_at"],
            paired_by=row["paired_by"],
            pairing_code_id=pairing_code_id,
        ),
        tenant=i.TenantRef(id=row["tenant_id"], name=row["tenant_name"]),
        location=i.LocationRef(id=row["location_id"], name=row["location_name"]),
        device_token=token,
        verifier_key_b64=pin.b64(key),
    )
