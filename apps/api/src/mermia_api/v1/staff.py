"""TM-157: the back office reads and manages the POS staff and their PINs on the real API
(docs/tamal/03-api-contract.md; the mock is apps/mock-api `routes_core.py`).

- `GET /v1/staff` (+ `/{id}`), `POST`, `PATCH`, `DELETE` (deactivate, `204`) and `PUT /{id}/pin`
  (`204`) need `staff.manage` on an account session (never a PIN), checked again against the
  membership in the database. A refusal (`403`) is logged as `staff.write_refused` with ids only.
- Who may do what to whom: an owner any role but `support`; an admin the same but never owner;
  a manager only creates and changes cashier, waiter and kitchen. Only an owner creates, changes,
  deactivates or sets the PIN of an owner (or makes one), and a manager touches only people who
  are cashier, waiter or kitchen (`403`, logged). A
  person is in a writer's reach when every location they work at is in the writer's scope, else
  `404`; the locations a writer links a person to must be in scope too (`404`, as a location
  out of scope).
- The PIN is never stored, returned or logged. The API derives what the POS needs from it
  (`tamal_contracts.pin`: salt, PBKDF2 pin key, sealed with the server secret; and one HMAC lookup
  per location, `ServerSecrets.pin_lookup`) and gives the database only that. Two active people of
  a location with one PIN is `409 conflict` (the unique index decides, so races lose too); after
  too many collisions of one manager the answer is `429 rate_limited` (`app.set_pin_lookups`).
  A `422` never echoes the request body, so a malformed PIN is not in it either.
- Adding a location to a person who has a PIN REMOVES the PIN (it cannot be derived for the new
  location): the answer says `has_pin: false`, the audit row says `pin_cleared: locations_changed`,
  and the person has no PIN until `PUT /pin` sets it again (removing a location keeps it).
- TM-694: bringing a deactivated person back (`is_active` true) also REMOVES the PIN (the old
  one never comes back to life; no collision is possible, so nothing is counted):
  `has_pin: false`, audit `pin_cleared: reactivated`. `Staff.editable` says whether the caller
  may change that person (their scope and the role rules above), so a screen can hide what the
  server would refuse.
- At most 20 requests that carry a PIN per account per hour (sliding window), colliding or not:
  a create with a PIN and `PUT /pin`. The 21st is `429
  rate_limited` with `Retry-After` and no derivation (no PBKDF2). Each attempt is an audit row
  `staff.pin_attempt` (no PIN, nothing derived) committed before the work, so it outlives a
  rollback. Separate from the collision limit of `app.set_pin_lookups`. The limit is per account:
  a tenant with N accounts that hold `staff.manage` allows 20 * N an hour (accepted).
- `version` that is not the row's: `409 version_conflict`; the same values again change nothing and
  write no audit row; one audit row per change (`staff.created|updated|archived|pin_set`).
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from secrets import token_bytes
from typing import Annotated, Any
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from mermia_api.server_secret import PIN_LOOKUP_VERSION, ServerSecrets, UnknownSecretVersion
from tamal_contracts import identity as i
from tamal_contracts import pin as pin_math
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P
from tamal_contracts.permissions import Role

from .core import perm
from .errors import ApiError, forbidden, not_found
from .pages import CursorParam, Limit, after, page
from .pos_device import pos_secrets
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

log = logging.getLogger(__name__)
router = APIRouter()

TAG = "Staff and devices"
CHECK_ES = "Revisa los datos e intenta de nuevo."
PIN_TAKEN_ES = "Otra persona activa de esta sucursal ya usa ese PIN. Elige otro."
CHANGED_ES = "Esta persona cambió desde que la viste. Revísala otra vez."

_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    409: {
        "model": ErrorResponse,
        "description": "`version_conflict`, or `conflict`: a PIN an active colleague uses.",
    },
    422: {"model": ErrorResponse, "description": "`validation_error`: the staff rules refuse it."},
    429: {"model": ErrorResponse, "description": "`rate_limited`: too many PINs refused lately."},
}
_REFUSED_BY_DATABASE = (
    psycopg.errors.InvalidParameterValue,
    psycopg.errors.CheckViolation,
    psycopg.errors.InvalidTextRepresentation,
    psycopg.errors.NumericValueOutOfRange,
    psycopg.errors.ForeignKeyViolation,
)
_COLUMNS = "id, display_name, role, location_ids, is_active, has_pin, user_id, version, editable"


def _staff(r: tuple[Any, ...]) -> i.Staff:
    return i.Staff(
        id=r[0],
        display_name=r[1],
        role=Role(r[2]),
        location_ids=list(r[3]),
        is_active=r[4],
        has_pin=r[5],
        user_id=r[6],
        version=r[7],
        editable=r[8],
    )


def _refused(s: Session, id: UUID | None) -> ApiError:
    # ids only: never the body, never a PIN
    log.warning(
        "staff.write_refused tenant=%s user=%s role=%s staff=%s request=%s",
        s.caller.tenant_id,
        s.caller.user_id,
        s.caller.role.value,
        id,
        s.request_id,
    )
    return forbidden()


def reader(s: UserSession) -> Session:
    """The permission is checked before the body and the server secret are looked at."""
    s.require(P.staff_manage)  # a refused read is a plain 403, as on the other routes
    return s


def manager(s: UserSession) -> Session:
    """The same for a write; its refusal is a security event (ids only)."""
    if P.staff_manage not in s.caller.permissions:
        raise _refused(s, None)
    return s


Reader = Annotated[Session, Depends(reader)]
Manager = Annotated[Session, Depends(manager)]


def _count_attempt(s: Session) -> None:
    """Counts a request that carries a PIN, before anything is derived (see the module docstring).
    The row is committed on its own; a commit ends the transaction's role and claims, so they are
    set again for the rest of the request."""
    row = _run(
        s,
        None,
        lambda: s.conn.execute(
            "select current_setting('request.jwt.claims', true), retry_after"
            " from app.staff_pin_attempt(%s)",
            (s.request_id,),
        ).fetchone(),
    )
    s.conn.commit()
    s.conn.execute("set local role authenticated")
    s.conn.execute("select set_config('request.jwt.claims', %s, true)", (row[0],))
    if row[1] > 0:
        raise ApiError(
            429,
            ErrorCode.rate_limited,
            f"Too many requests with a PIN. Retry in {row[1]} seconds.",
            "Demasiados intentos con PIN. Intenta de nuevo más tarde.",
            headers={"Retry-After": str(row[1])},
        )


def lazy_secrets() -> Callable[[], ServerSecrets]:
    """The server secret only when a PIN is there to derive: a create with no PIN needs none."""
    return pos_secrets


LazySecrets = Annotated[Callable[[], ServerSecrets], Depends(lazy_secrets)]


def _secret_missing() -> ApiError:
    log.error(
        "staff: the server secret has no version %s, so no PIN can be set", PIN_LOOKUP_VERSION
    )
    return ApiError(
        503,
        ErrorCode.unavailable,
        f"The server cannot set PINs: its secret version {PIN_LOOKUP_VERSION} is missing.",
        "No se pueden guardar PIN por ahora. Avisa a soporte.",
        headers={"Retry-After": "60"},
    )


def _read(s: Session, id: UUID) -> i.Staff:
    row = s.conn.execute(
        f"select {_COLUMNS} from app.read_staff(%s, true, %s, 1)", (id, after(None))
    ).fetchone()
    if row is None:
        raise not_found("staff member")
    return _staff(row)


def _run(s: Session, id: UUID | None, call: Callable[[], Any]) -> Any:
    """A write in the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, id) from None
    except psycopg.errors.NoDataFound:
        raise not_found("staff member") from None
    except psycopg.errors.UniqueViolation as exc:
        if exc.diag.constraint_name != "staff_location_pin_key":
            raise  # any other unique index: not a PIN
        # the unique index of PINs, when a race got past every check
        raise ApiError(
            409, ErrorCode.conflict, "A colleague uses this PIN.", PIN_TAKEN_ES, _pin_detail()
        ) from None
    except _REFUSED_BY_DATABASE as exc:
        field = (
            exc.diag.message_detail
            if isinstance(exc, psycopg.errors.InvalidParameterValue)
            else None
        )
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The staff rules refuse this.",
            CHECK_ES,
            details=[ErrorDetail(field=field, message="refused")] if field else [],
        ) from None


def _pin_detail() -> list[ErrorDetail]:
    return [ErrorDetail(field="pin", message="taken")]


def _answer_pin(s: Session, outcome: str, retry_after: int) -> None:
    """What a PIN the database did not take is answered. The collision log row was written in the
    transaction and must survive, so it is committed before the error leaves."""
    if outcome in ("set", "created", "changed", "same"):
        return
    if outcome == "stale":
        raise ApiError(
            409, ErrorCode.conflict, "The person changed meanwhile. Try again.", CHANGED_ES
        )
    s.conn.commit()
    if outcome == "wait":
        raise ApiError(
            429,
            ErrorCode.rate_limited,
            f"Too many PINs refused lately. Retry in {retry_after} seconds.",
            "Demasiados PIN rechazados. Intenta más tarde.",
            headers={"Retry-After": str(retry_after)},
        )
    raise ApiError(
        409, ErrorCode.conflict, "A colleague uses this PIN.", PIN_TAKEN_ES, _pin_detail()
    )


@dataclass(frozen=True)
class PinMaterial:
    """What the database keeps of a PIN. Nothing here is the PIN, and the PIN is not in `repr`."""

    salt: bytes = field(repr=False)
    sealed: bytes = field(repr=False)
    iterations: int
    digits: int
    lookups: list[bytes] = field(repr=False)

    def args(self) -> tuple[Any, ...]:
        return (self.salt, self.sealed, self.iterations, self.digits, self.lookups)


def _derive(
    secrets: ServerSecrets, tenant: UUID, staff_id: UUID, locations: list[UUID], pin_digits: str
) -> PinMaterial:
    salt = token_bytes(pin_math.SALT_BYTES)
    iterations = pin_math.DEFAULT_ITERATIONS
    key = pin_math.pin_key(pin_digits, salt, iterations)
    try:
        return PinMaterial(
            salt=salt,
            sealed=secrets.seal_pin_key(tenant, staff_id, key),
            iterations=iterations,
            digits=len(pin_digits),
            lookups=[secrets.pin_lookup(loc, pin_digits) for loc in locations],
        )
    except UnknownSecretVersion:
        raise _secret_missing() from None


# Reads ------------------------------------------------------------
@router.get(
    "/staff",
    tags=[TAG],
    summary="List staff",
    responses={404: _RESPONSES[404]},
    **perm(P.staff_manage),
)
def list_staff(
    s: Reader,
    include_inactive: Annotated[bool, Query(description="Also return deactivated people.")] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[i.Staff]:
    rows = s.conn.execute(
        f"select {_COLUMNS} from app.read_staff(null, %s, %s, %s)",
        (include_inactive, after(cursor), limit + 1),
    ).fetchall()
    return page([_staff(r) for r in rows], limit, lambda m: m.id)


@router.get(
    "/staff/{id}",
    tags=[TAG],
    summary="Read a staff member",
    responses={404: _RESPONSES[404]},
    **perm(P.staff_manage),
)
def get_staff(id: UUID, s: Reader) -> i.Staff:
    return _read(s, id)


# Writes ------------------------------------------------------------
@router.post(
    "/staff",
    tags=[TAG],
    status_code=201,
    summary="Create a staff member",
    response_model=i.Staff,
    responses=_RESPONSES,
    **perm(P.staff_manage),
)
def create_staff(
    body: i.StaffCreate,
    s: Manager,
    get_secrets: LazySecrets,
    idempotency_key: IdempotencyKey = None,
) -> JSONResponse:
    staff_id = uuid4()
    material = None
    masked = body
    if body.pin is not None:
        _count_attempt(s)
        secrets = get_secrets()
        material = _derive(secrets, s.caller.tenant_id, staff_id, body.location_ids, body.pin)
        # The key's fingerprint hashes the body, and a plain hash of a 4 to 6 digit PIN would give
        # it away: it sees a keyed hash (own label) instead, so another PIN under the same key is
        # an `idempotency_conflict`.
        masked = body.model_copy(update={"pin": secrets.pin_fingerprint(body.pin)})

    def create() -> i.Staff:
        values = body.model_dump(mode="json", include={"display_name", "role"})
        none: tuple[Any, ...] = (None, None, None, None, None)
        row = _run(
            s,
            None,
            lambda: s.conn.execute(
                "select outcome, retry_after, staff_id from app.create_staff"
                "(%s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (
                    Jsonb(values),
                    staff_id,
                    body.location_ids,
                    *(material.args() if material else none),
                    s.request_id,
                ),
            ).fetchone(),
        )
        _answer_pin(s, row[0], row[1])
        return _read(s, row[2])

    return idempotent(s, idempotency_key, "POST /v1/staff", masked, create)


@router.patch(
    "/staff/{id}",
    tags=[TAG],
    summary="Update a staff member",
    responses=_RESPONSES,
    **perm(P.staff_manage),
)
def update_staff(id: UUID, body: i.StaffUpdate, s: Manager) -> i.Staff:
    fields = body.model_fields_set - {"version"}
    nulls = sorted(f for f in fields if getattr(body, f) is None)
    if nulls:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "These fields cannot be null.",
            CHECK_ES,
            details=[ErrorDetail(field=f, message="may not be null") for f in nulls],
        )
    changes = body.model_dump(mode="json", include=set(fields))
    row = _run(
        s,
        id,
        lambda: s.conn.execute(
            "select outcome, retry_after, version from app.update_staff(%s, %s, %s, %s)",
            (id, Jsonb(changes), body.version, s.request_id),
        ).fetchone(),
    )
    if row[0] == "stale":
        raise ApiError(
            409, ErrorCode.version_conflict, f"The staff member is at version {row[2]}.", CHANGED_ES
        )
    _answer_pin(s, row[0], row[1])
    return _read(s, id)


@router.delete(
    "/staff/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a staff member",
    description="Hides it from now on. History that points at it is kept.",
    responses=_RESPONSES,
    **perm(P.staff_manage),
)
def archive_staff(id: UUID, s: Manager) -> Response:
    _run(
        s,
        id,
        lambda: s.conn.execute(
            "select changed from app.archive_staff(%s, %s)", (id, s.request_id)
        ).fetchone(),
    )
    return Response(status_code=204)


@router.put(
    "/staff/{id}/pin",
    tags=[TAG],
    status_code=204,
    summary="Set a person's PIN",
    description="Write-only. Two active people in one location cannot share a PIN (409).",
    responses=_RESPONSES,
    **perm(P.staff_manage),
)
def set_staff_pin(id: UUID, body: i.PinSet, s: Manager, get_secrets: LazySecrets) -> Response:
    person = _read(s, id)  # 404 when not theirs; its locations are what the lookups are made for
    if not person.location_ids:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The person works at no location, so a PIN has no place to be used.",
            "Esta persona no tiene sucursales. Asígnale una primero.",
            details=[ErrorDetail(field="location_ids", message="none")],
        )
    _count_attempt(s)
    material = _derive(get_secrets(), s.caller.tenant_id, id, person.location_ids, body.pin)
    row = _run(
        s,
        id,
        lambda: s.conn.execute(
            "select outcome, retry_after from app.set_staff_pin(%s, %s, %s, %s, %s, %s, %s, %s)",
            (id, person.location_ids, *material.args(), s.request_id),
        ).fetchone(),
    )
    _answer_pin(s, row[0], row[1])
    return Response(status_code=204)
