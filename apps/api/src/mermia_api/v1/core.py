"""Session and settings: `GET /v1/health`, `GET /v1/me` and `GET /v1/locations/{id}`.

Signatures copied from apps/mock-api (`routes_core.py`); each later ticket adds its routes the
same way, one module per domain.
"""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter

from tamal_contracts import API_VERSION
from tamal_contracts import identity as i
from tamal_contracts.permissions import Permission as P

from .errors import not_found
from .pos_config import min_app_version
from .session import UserSession


def perm(permission: P) -> dict[str, Any]:
    """Route keyword arguments that record which permission the endpoint needs."""
    return {"openapi_extra": {"x-permission": permission.value}}


router = APIRouter()

_LOCATION = """select id, name, timezone, address, business_day_cutoff,
                      coalesce(closed_weekdays, '{}'), coalesce(receipt, '{}'), version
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
    )


@router.get("/locations/{id}", tags=["Settings"], summary="Read a location", **perm(P.catalog_read))
def get_location(id: UUID, s: UserSession) -> i.Location:
    s.require(P.catalog_read)
    row = s.conn.execute(_LOCATION + " where id = %s", (id,)).fetchone()
    if row is None:  # not there, or another tenant's: the same answer
        raise not_found("location")
    return _location(row)
