"""TM-2223: suppliers on the real API (docs/tamal/03-api-contract.md; the writes and their rules are
`migrations/20261230160000_supplier_writes.sql`).

- `GET /v1/suppliers` and `/{id}` need `purchasing.read`; read as the account, so row-level security
  keeps them to its tenant. Archived ones only with `include_inactive`.
- `POST` (`Idempotency-Key` replays the first answer), `PATCH` and `DELETE` (archive) need
  `purchasing.write` on an account session. The name of another active supplier is `409 conflict`.
- An archived supplier keeps its purchases, orders, expenses and ingredients.
"""

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Response
from fastapi.responses import JSONResponse

from tamal_contracts import purchasing as pu
from tamal_contracts.common import Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import not_found
from .inventory import _ARCHIVE, _RESPONSES, IncludeInactive, _load, _update
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .stock_entries import _create, _write
from .writes import IdempotencyKey

TAG = "Purchasing"
NOUN = "supplier"
CHANGED_ES = "Este proveedor cambió desde que lo viste. Revísalo otra vez."
_NULLABLE = frozenset({"rfc", "contact_name", "phone", "notes"})
_FIELDS = tuple(pu.Supplier.model_fields)
_SUPPLIER = f"select {', '.join(f's.{f}' for f in _FIELDS)} from public.supplier s"

router = APIRouter()


def _supplier(r: tuple[Any, ...]) -> pu.Supplier:
    return pu.Supplier(**dict(zip(_FIELDS, r, strict=True)))


def _read(s: Session, id: UUID) -> pu.Supplier:
    found = _load(s, _SUPPLIER, _supplier, "s", "s.id = %s", id)
    if not found:
        raise not_found(NOUN)
    return found[0]


@router.get("/suppliers", tags=[TAG], summary="List suppliers", **perm(P.purchasing_read))
def list_suppliers(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[pu.Supplier]:
    s.require(P.purchasing_read)
    where = "s.id > %s and (%s or s.is_active) order by s.id limit %s"
    args = (after(cursor), include_inactive, limit + 1)
    return page(_load(s, _SUPPLIER, _supplier, "s", where, *args), limit, lambda m: m.id)


@router.get(
    "/suppliers/{id}",
    tags=[TAG],
    summary="Read a supplier",
    responses={404: _RESPONSES[404]},
    **perm(P.purchasing_read),
)
def get_supplier(id: UUID, s: UserSession) -> pu.Supplier:
    s.require(P.purchasing_read)
    return _read(s, id)


@router.post(
    "/suppliers",
    tags=[TAG],
    status_code=201,
    summary="Create a supplier",
    response_model=pu.Supplier,
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def create_supplier(
    body: pu.SupplierCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s,
        P.purchasing_write,
        NOUN,
        "create_supplier",
        body,
        idempotency_key,
        "POST /v1/suppliers",
        _read,
    )


@router.patch(
    "/suppliers/{id}",
    tags=[TAG],
    summary="Update a supplier",
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def update_supplier(id: UUID, body: pu.SupplierUpdate, s: UserSession) -> pu.Supplier:
    got: pu.Supplier = _update(
        s,
        NOUN,
        "update_supplier",
        id,
        body,
        _NULLABLE,
        _read,
        in_use_es="",  # nothing refuses an archive
        changed_es=CHANGED_ES,
        permission=P.purchasing_write,
    )
    return got


@router.delete(
    "/suppliers/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a supplier",
    description=_ARCHIVE,
    responses=_RESPONSES,
    **perm(P.purchasing_write),
)
def archive_supplier(id: UUID, s: UserSession) -> Response:
    _write(s, P.purchasing_write, NOUN, "archive_supplier", id, id)
    return Response(status_code=204)
