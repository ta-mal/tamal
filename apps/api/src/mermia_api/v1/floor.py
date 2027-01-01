"""TM-156: the back office reads and changes the floor (dining areas and tables) and the prep
stations on the real API (docs/tamal/03-api-contract.md; the mock is apps/mock-api
`routes_core.py`).

- `GET /v1/floor/areas`, `/v1/floor/tables`, `/v1/stations` (+ `/{id}`) need `catalog.read`; read
  as the account, so row-level security keeps them to the caller's tenant and locations. Archived
  ones only with `include_inactive`.
- `POST` (`201`, `Idempotency-Key` replays the first answer), `PATCH` and `DELETE` (archive, `204`)
  need `catalog.write` on an account session (never a PIN), checked again against the membership in
  the database. A refusal (`403`) is logged as `floor.write_refused` with ids only.
- Each kind belongs to one location: a writer needs it in their scope, else `404` (as a location out
  of scope). A table is in its area's location and moves only to an area of that location (`422`).
- A table label is unique among the active tables of a location (`409 conflict`).
- In use is `409 conflict` and changes nothing: an area with active tables, a table with an open
  order, a station that active menu items are routed to. A `DELETE` and `is_active: false` run the
  same check under the same locks. A `version` that is not the row's answers `409 version_conflict`.
- One audit row per change (`dining_area|dining_table|prep_station` `.created|updated|archived`);
  the same values again write none. The devices pull the change through the `sync_catalog` triggers
  that already exist on the three tables.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from pydantic import BaseModel

from tamal_contracts import catalog as c
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, forbidden, not_found
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

log = logging.getLogger(__name__)
router = APIRouter()

TAG = "Floor and stations"
CHECK_ES = "Revisa los datos e intenta de nuevo."

_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
    409: {
        "model": ErrorResponse,
        "description": "`version_conflict`, or `conflict`: in use, or the table label is taken.",
    },
    422: {"model": ErrorResponse, "description": "`validation_error`: the catalog refuses it."},
}
_REFUSED_BY_CATALOG = (
    psycopg.errors.InvalidParameterValue,
    psycopg.errors.CheckViolation,
    psycopg.errors.InvalidTextRepresentation,
    psycopg.errors.NumericValueOutOfRange,
    psycopg.errors.ForeignKeyViolation,
)
LABEL_TAKEN_ES = "Ya hay una mesa activa con esa etiqueta en esta sucursal. Usa otra."


@dataclass(frozen=True)
class Kind:
    noun: str
    table: str
    columns: str
    make: Callable[[Any], BaseModel]
    sql: str  # the `app.` function name stem: create_<sql>, update_<sql>, archive_<sql>
    in_use_es: str
    changed_es: str
    nullable: frozenset[str] = frozenset()  # PATCH fields a null clears


AREA = Kind(
    "area",
    "public.dining_area",
    "id, location_id, name, sort_order, is_active, version",
    lambda r: c.Area(
        id=r[0], location_id=r[1], name=r[2], sort_order=r[3], is_active=r[4], version=r[5]
    ),
    "dining_area",
    "Esta área todavía tiene mesas activas. Archívalas o muévelas primero.",
    "Esta área cambió desde que la viste. Revísala otra vez.",
)
TABLE = Kind(
    "table",
    "public.dining_table",
    "id, area_id, label, seats, sort_order, is_active, version",
    lambda r: c.Table(
        id=r[0],
        area_id=r[1],
        label=r[2],
        seats=r[3],
        sort_order=r[4],
        is_active=r[5],
        version=r[6],
    ),
    "dining_table",
    "Esta mesa tiene una cuenta abierta. Ciérrala o cancélala primero.",
    "Esta mesa cambió desde que la viste. Revísala otra vez.",
    frozenset({"seats"}),
)
STATION = Kind(
    "station",
    "public.prep_station",
    "id, location_id, name, kind::text, is_active, version",
    lambda r: c.Station(
        id=r[0], location_id=r[1], name=r[2], kind=c.StationKind(r[3]), is_active=r[4], version=r[5]
    ),
    "prep_station",
    "A esta estación todavía se enrutan productos activos. Cámbiales la estación primero.",
    "Esta estación cambió desde que la viste. Revísala otra vez.",
)


def _load(s: Session, k: Kind, where: str, args: tuple[Any, ...]) -> list[Any]:
    rows = s.conn.execute(
        f"select {k.columns} from {k.table} where tenant_id = %s and {where}",
        (s.caller.tenant_id, *args),
    ).fetchall()
    return [k.make(r) for r in rows]


def _read(s: Session, k: Kind, id: UUID) -> Any:
    found = _load(s, k, "id = %s", (id,))
    if not found:
        raise not_found(k.noun)
    return found[0]


def _list(s: Session, k: Kind, include_inactive: bool, limit: int, cursor: str | None) -> Page[Any]:
    found = _load(
        s,
        k,
        "id > %s and (%s or is_active) order by id limit %s",
        (after(cursor), include_inactive, limit + 1),
    )
    return page(found, limit, lambda m: m.id)


def _refused(s: Session, k: Kind, id: UUID | None) -> ApiError:
    log.warning(
        "floor.write_refused kind=%s tenant=%s user=%s role=%s id=%s request=%s",
        k.noun,
        s.caller.tenant_id,
        s.caller.user_id,
        s.caller.role.value,
        id,
        s.request_id,
    )
    return forbidden()


def _run(s: Session, k: Kind, id: UUID | None, call: Callable[[], Any]) -> Any:
    """A write in the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, k, id) from None
    except psycopg.errors.NoDataFound:
        raise not_found(k.noun) from None
    except psycopg.errors.RestrictViolation:
        raise ApiError(409, ErrorCode.conflict, f"The {k.noun} is in use.", k.in_use_es) from None
    except psycopg.errors.UniqueViolation:
        raise ApiError(
            409, ErrorCode.conflict, "Another active table has this label.", LABEL_TAKEN_ES
        ) from None
    except _REFUSED_BY_CATALOG as exc:
        field = (
            exc.diag.message_detail
            if isinstance(exc, psycopg.errors.InvalidParameterValue)
            else None
        )
        raise ApiError(
            422,
            ErrorCode.validation_error,
            f"The catalog refuses this {k.noun}.",
            CHECK_ES,
            details=[ErrorDetail(field=field, message="refused")] if field else [],
        ) from None


def _create(k: Kind, body: BaseModel, s: Session, key: str | None, route: str) -> JSONResponse:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, k, None)

    def create() -> Any:
        row = _run(
            s,
            k,
            None,
            lambda: s.conn.execute(
                f"select id from app.create_{k.sql}(%s, %s)",
                (Jsonb(body.model_dump(mode="json")), s.request_id),
            ).fetchone(),
        )
        return _read(s, k, row[0])

    return idempotent(s, key, route, body, create)


def _update(k: Kind, id: UUID, body: Any, s: Session) -> Any:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, k, id)
    fields = body.model_fields_set - {"version"}
    nulls = sorted(f for f in fields - k.nullable if getattr(body, f) is None)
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
        k,
        id,
        lambda: s.conn.execute(
            f"select outcome, version from app.update_{k.sql}(%s, %s, %s, %s)",
            (id, Jsonb(changes), body.version, s.request_id),
        ).fetchone(),
    )
    if row[0] == "stale":
        raise ApiError(
            409, ErrorCode.version_conflict, f"The {k.noun} is at version {row[1]}.", k.changed_es
        )
    return _read(s, k, id)


def _archive(k: Kind, id: UUID, s: Session) -> Response:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, k, id)
    _run(
        s,
        k,
        id,
        lambda: s.conn.execute(
            f"select changed from app.archive_{k.sql}(%s, %s)", (id, s.request_id)
        ).fetchone(),
    )
    return Response(status_code=204)


IncludeInactive = Annotated[bool, Query(description="Also return archived rows.")]
_ARCHIVE = "Hides it from now on. History that points at it is kept."


# Areas ------------------------------------------------------------
@router.get(
    "/floor/areas",
    tags=[TAG],
    summary="List areas",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def list_areas(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.Area]:
    s.require(P.catalog_read)
    return _list(s, AREA, include_inactive, limit, cursor)


@router.get(
    "/floor/areas/{id}",
    tags=[TAG],
    summary="Read an area",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def get_area(id: UUID, s: UserSession) -> c.Area:
    s.require(P.catalog_read)
    got: c.Area = _read(s, AREA, id)
    return got


@router.post(
    "/floor/areas",
    tags=[TAG],
    status_code=201,
    summary="Create an area",
    response_model=c.Area,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def create_area(
    body: c.AreaCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(AREA, body, s, idempotency_key, "POST /v1/floor/areas")


@router.patch(
    "/floor/areas/{id}",
    tags=[TAG],
    summary="Update an area",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def update_area(id: UUID, body: c.AreaUpdate, s: UserSession) -> c.Area:
    got: c.Area = _update(AREA, id, body, s)
    return got


@router.delete(
    "/floor/areas/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive an area",
    description=_ARCHIVE,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def archive_area(id: UUID, s: UserSession) -> Response:
    return _archive(AREA, id, s)


# Tables ------------------------------------------------------------
@router.get(
    "/floor/tables",
    tags=[TAG],
    summary="List tables",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def list_tables(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.Table]:
    s.require(P.catalog_read)
    return _list(s, TABLE, include_inactive, limit, cursor)


@router.get(
    "/floor/tables/{id}",
    tags=[TAG],
    summary="Read a table",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def get_table(id: UUID, s: UserSession) -> c.Table:
    s.require(P.catalog_read)
    got: c.Table = _read(s, TABLE, id)
    return got


@router.post(
    "/floor/tables",
    tags=[TAG],
    status_code=201,
    summary="Create a table",
    response_model=c.Table,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def create_table(
    body: c.TableCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(TABLE, body, s, idempotency_key, "POST /v1/floor/tables")


@router.patch(
    "/floor/tables/{id}",
    tags=[TAG],
    summary="Update a table",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def update_table(id: UUID, body: c.TableUpdate, s: UserSession) -> c.Table:
    got: c.Table = _update(TABLE, id, body, s)
    return got


@router.delete(
    "/floor/tables/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a table",
    description=_ARCHIVE,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def archive_table(id: UUID, s: UserSession) -> Response:
    return _archive(TABLE, id, s)


# Stations ------------------------------------------------------------
@router.get(
    "/stations",
    tags=[TAG],
    summary="List stations",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def list_stations(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.Station]:
    s.require(P.catalog_read)
    return _list(s, STATION, include_inactive, limit, cursor)


@router.get(
    "/stations/{id}",
    tags=[TAG],
    summary="Read a station",
    responses={404: _RESPONSES[404]},
    **perm(P.catalog_read),
)
def get_station(id: UUID, s: UserSession) -> c.Station:
    s.require(P.catalog_read)
    got: c.Station = _read(s, STATION, id)
    return got


@router.post(
    "/stations",
    tags=[TAG],
    status_code=201,
    summary="Create a station",
    response_model=c.Station,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def create_station(
    body: c.StationCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(STATION, body, s, idempotency_key, "POST /v1/stations")


@router.patch(
    "/stations/{id}",
    tags=[TAG],
    summary="Update a station",
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def update_station(id: UUID, body: c.StationUpdate, s: UserSession) -> c.Station:
    # TODO: #2124 keep `receives_on_screen` (TM-2116): `app.update_prep_station` refuses the
    # field today (`422`), so it is never silently dropped, and `STATION` reads it as off.
    got: c.Station = _update(STATION, id, body, s)
    return got


@router.delete(
    "/stations/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a station",
    description=_ARCHIVE,
    responses=_RESPONSES,
    **perm(P.catalog_write),
)
def archive_station(id: UUID, s: UserSession) -> Response:
    return _archive(STATION, id, s)
