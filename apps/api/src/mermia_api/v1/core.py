"""Session and settings: `GET /v1/health`, `GET /v1/me` and the locations (TM-152).

- `GET /v1/locations` and `GET /v1/locations/{id}`: `catalog.read`; row-level security keeps them
  to the tenant and the account's locations (another tenant's is `404`).
- `POST /v1/locations` and `PATCH /v1/locations/{id}`: `settings.manage` (owner, admin), on an
  account session, checked again in the database (`app.settings_writer`). A `version` that is not
  the location's answers `409 version_conflict`; the same values again write nothing. One audit row
  each: `location.created`, `location.updated` (only what changed). The one function that makes a
  location row is `app.insert_location`, which the onboarding script calls too.

- `GET /v1/settings` (`catalog.read`) and `PATCH /v1/settings` (`settings.manage`, TM-305): the
  restaurant's POS settings; see `update_settings`. `app.create_pairing_code` refuses until they
  are saved (`devices.py`).

Signatures copied from apps/mock-api (`routes_core.py`); each later ticket adds its routes the
same way, one module per domain.
"""

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import psycopg
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from tamal_contracts import API_VERSION
from tamal_contracts import identity as i
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P

from .errors import ApiError, forbidden, not_found
from .pages import CursorParam, Limit, after, page
from .pos_config import min_app_version
from .session import Session, UserSession
from .writes import IdempotencyKey, audit, idempotent


def perm(permission: P) -> dict[str, Any]:
    """Route keyword arguments that record which permission the endpoint needs."""
    return {"openapi_extra": {"x-permission": permission.value}}


router = APIRouter()

_LOCATION = """select id, name, timezone, address, business_day_cutoff,
                      coalesce(closed_weekdays, '{}'), coalesce(receipt, '{}'), version,
                      quick_notes, seats_enabled, waiters_collect
               from public.location"""


def _location(row: tuple[Any, ...]) -> i.Location:
    return i.Location(
        id=row[0],
        name=row[1],
        timezone=row[2],
        address=row[3],
        business_day_cutoff=row[4],
        closed_weekdays=list(row[5]),
        receipt=i.ReceiptHeader.model_validate(row[6]),
        version=row[7],
        quick_notes=list(row[8]),
        seats_enabled=row[9],
        waiters_collect=row[10],
    )


@router.get(
    "/health",
    tags=["Session"],
    summary="Is the server there",
    description="Needs no token: for the app's own check that it reaches the server, also "
    "before a device is paired and while it is locked.",
)
def get_health() -> i.Health:
    """No database call and never `426`: this is how an old app learns it must update."""
    return i.Health(
        api_version=API_VERSION,
        min_app_version=min_app_version(),
        server_time=datetime.now(UTC),
    )


@router.get("/me", tags=["Session"], summary="Who am I and what may I see")
def get_me(s: UserSession) -> i.Me:
    """The app builds its navigation from `permissions`."""
    c = s.caller
    # Row-level security returns only the locations the claims allow.
    rows = s.conn.execute("select id, name from public.location order by name, id").fetchall()
    return i.Me(
        session=c.session,
        user=i.UserRef(id=c.user_id, name=c.user_name, email=c.user_email),
        tenant=i.TenantRef(id=c.tenant_id, name=c.tenant_name),
        role=c.role,
        permissions=c.permissions,
        all_locations=c.all_locations,
        locations=[i.LocationRef(id=r[0], name=r[1]) for r in rows],
        staff_id=c.staff_id,  # a PIN session's person (#590); an account's link waits on #551
        device_id=c.device_id,
    )


@router.get("/locations/{id}", tags=["Settings"], summary="Read a location", **perm(P.catalog_read))
def get_location(id: UUID, s: UserSession) -> i.Location:
    s.require(P.catalog_read)
    row = s.conn.execute(_LOCATION + " where id = %s", (id,)).fetchone()
    if row is None:  # not there, or another tenant's: the same answer
        raise not_found("location")
    return _location(row)


_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    409: {"model": ErrorResponse, "description": "`version_conflict`: it changed meanwhile."},
    422: {"model": ErrorResponse, "description": "`validation_error`: the database refuses it."},
}
_REFUSED_BY_DATABASE = (
    psycopg.errors.CheckViolation,  # 23514: a bad time zone, a blank or long name
    psycopg.errors.NotNullViolation,  # 23502
    psycopg.errors.InvalidTextRepresentation,  # 22P02
)
CHANGED_ES = "Esta sucursal cambió desde que la viste. Revísala otra vez."
CHECK_ES = "Revisa los datos e intenta de nuevo."


def _write(call: Callable[[], Any]) -> Any:
    """A location write in the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise forbidden() from None
    except psycopg.errors.NoDataFound:
        raise not_found("location") from None
    except _REFUSED_BY_DATABASE as exc:
        column = exc.diag.column_name
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The database refuses this location.",
            CHECK_ES,
            details=[ErrorDetail(field=column, message="refused")] if column else [],
        ) from None


def _read(s: Session, id: UUID) -> i.Location:
    """The location as the account sees it, after a write."""
    row = s.conn.execute(_LOCATION + " where id = %s", (id,)).fetchone()
    if row is None:
        raise not_found("location")
    return _location(row)


@router.get("/locations", tags=["Settings"], summary="List locations", **perm(P.catalog_read))
def list_locations(
    s: UserSession,
    include_inactive: bool = False,  # the contract's parameter; a location is never archived
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[i.Location]:
    s.require(P.catalog_read)
    rows = s.conn.execute(
        _LOCATION + " where id > %s order by id limit %s", (after(cursor), limit + 1)
    ).fetchall()
    return page([_location(r) for r in rows], limit, lambda loc: loc.id)


@router.post(
    "/locations",
    tags=["Settings"],
    status_code=201,
    summary="Create a location",
    response_model=i.Location,
    responses=_RESPONSES,
    **perm(P.settings_manage),
)
def create_location(
    body: i.LocationCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    s.require(P.settings_manage)

    def create() -> i.Location:
        values = body.model_dump(mode="json")
        row = _write(
            lambda: s.conn.execute(
                "select app.api_create_location(%s)", (Jsonb(values),)
            ).fetchone()
        )
        audit(s, "location.created", "location", row[0], None, values)
        return _read(s, row[0])

    return idempotent(s, idempotency_key, "POST /v1/locations", body, create)


@router.patch(
    "/locations/{id}",
    tags=["Settings"],
    summary="Update a location",
    responses=_RESPONSES,
    **perm(P.settings_manage),
)
def update_location(id: UUID, body: i.LocationUpdate, s: UserSession) -> i.Location:
    s.require(P.settings_manage)
    # A null clears only the address; on any other field it means "leave it".
    sent = body.model_dump(mode="json", include=body.model_fields_set - {"version"})
    changes = {k: v for k, v in sent.items() if v is not None or k == "address"}
    row = _write(
        lambda: s.conn.execute(
            "select outcome, old_values, new_values, new_version"
            " from app.api_update_location(%s, %s, %s)",
            (id, Jsonb(changes), body.version),
        ).fetchone()
    )
    outcome, old, new, version = row
    if outcome == "stale":
        raise ApiError(
            409, ErrorCode.version_conflict, f"The location is at version {version}.", CHANGED_ES
        )
    if outcome == "updated":
        keys = [k for k in new if new[k] != old[k]]
        before, after_ = {k: old[k] for k in keys}, {k: new[k] for k in keys}
        audit(s, "location.updated", "location", id, before, after_)
    return _read(s, id)


# The restaurant's settings (TM-305) --------------------------------------------------------------

NO_SETTINGS_EN = "send at least one setting to change"
NO_SETTINGS_ES = "No hay ajustes que guardar."
SETTINGS_CHANGED_ES = "Los ajustes cambiaron desde que los viste. Revísalos otra vez."
_SETTINGS_RESPONSES: dict[int | str, dict[str, Any]] = {
    409: {"model": ErrorResponse, "description": "`version_conflict`: it changed meanwhile."},
    422: {
        "model": ErrorResponse,
        "description": "`validation_error`: a bad value (the rate is 0.16 or 0.08 only).",
    },
}


def _settings(s: Session) -> i.TenantSettings:
    row = s.conn.execute(
        "select settings, version, chart_colors from app.api_read_settings()"
    ).fetchone()
    if row is None:
        raise not_found("settings")
    return i.TenantSettings.model_validate({**row[0], "version": row[1], "chart_colors": row[2]})


@router.get(
    "/settings", tags=["Settings"], summary="Read the restaurant's settings", **perm(P.catalog_read)
)
def get_settings(s: UserSession) -> i.TenantSettings:
    """A restaurant that never saved them reads as the starter settings (IVA 16 %, tips, short
    reason lists in Mexican Spanish); its first `PATCH` saves them whole."""
    s.require(P.catalog_read)
    return _settings(s)


@router.patch(
    "/settings",
    tags=["Settings"],
    summary="Change the restaurant's settings",
    responses=_SETTINGS_RESPONSES,
    **perm(P.settings_manage),
)
def update_settings(body: i.TenantSettingsUpdate, s: UserSession) -> i.TenantSettings:
    """`settings.manage` on an account session, checked again in the database
    (`app.settings_writer`). A null leaves a field alone; a `version` that is not the current
    one is `409 version_conflict`; the same values again write nothing. The first save of a
    restaurant writes the whole document, even when the values sent equal the starters. A body
    with no field to change is `422`. One audit row: `settings.saved` (the first, with every
    value) or `settings.updated` (only what changed)."""
    s.require(P.settings_manage)
    sent = body.model_dump(mode="json", include=body.model_fields_set - {"version"})
    changes = {k: v for k, v in sent.items() if v is not None}
    if not changes:
        raise ApiError(422, ErrorCode.validation_error, NO_SETTINGS_EN, NO_SETTINGS_ES)
    try:
        row = s.conn.execute(
            "select outcome, was_saved, old_values, new_values, new_version"
            " from app.api_update_settings(%s, %s)",
            (Jsonb(changes), body.version),
        ).fetchone()
    except psycopg.errors.InsufficientPrivilege:
        raise forbidden() from None
    except psycopg.errors.NoDataFound:
        raise not_found("settings") from None
    except psycopg.errors.CheckViolation as exc:
        column = exc.diag.column_name
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "The database refuses these settings.",
            CHECK_ES,
            details=[ErrorDetail(field=column, message="refused")] if column else [],
        ) from None
    if row is None:
        raise not_found("settings")
    outcome, was_saved, old, new, version = row
    if outcome == "stale":
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            f"The settings are at version {version}.",
            SETTINGS_CHANGED_ES,
        )
    settings = _settings(s)
    if outcome == "updated":
        if was_saved:
            keys = [k for k in new if new[k] != old[k]]
            if keys:
                audit(s, "settings.updated", "tenant", s.caller.tenant_id,
                      {k: old[k] for k in keys}, {k: new[k] for k in keys})  # fmt: skip
        else:
            colors = settings.chart_colors.model_dump(mode="json")
            audit(s, "settings.saved", "tenant", s.caller.tenant_id, None,
                  {**new, "chart_colors": colors})  # fmt: skip
    return settings
