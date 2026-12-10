"""#462: the back office changes a menu item's price-check marks (docs/tamal/03-api-contract.md,
the menu routes and section 5.1 `price_changed`; the mock is apps/mock-api `routes_core.py`).

- `PATCH /v1/menu/items/{id}` takes the contract's `MenuItemUpdate` and answers `MenuItem`, as
  the mock does. For now it changes only `open_price` and `sold_by_weight`: a body that sets any
  other field (but `version` and `location_id`) answers `422 validation_error` and changes nothing.
  TODO: #463 the rest of the menu write route (name, price, category and the other fields).
- Account session only, with `catalog.write` (owner, admin, manager): `app.set_menu_item_marks`
  checks the membership, the item's tenant and location, and refuses a manager whose locations do
  not cover an item every location sells. Never a PIN session and never the WhatsApp agent's tools:
  any agent tool for it goes through `propose_change`. A refusal (`403`) is logged as a security
  event, `menu_item.mark_refused`, with ids only (#470).
- A change writes one audit row, `menu_item.marked`, with the marks before and after, in
  `app.set_menu_item_marks` itself (#470), so no caller can skip it. The same value again changes
  nothing and writes none. A `version` that is not the item's answers `409 version_conflict`.
- The answer is the item as a device at `location_id` sees it (the location in the body; else the
  item's own; else the first of the caller's locations where it has a price today), read as the
  account after the permission checks (#470). `price` is 0 when it has no price in effect there
  today. A location the caller cannot see is `404` "menu item", and the change rolls back.
"""

import logging
from typing import Any
from uuid import UUID

import psycopg
from fastapi import APIRouter

from mermia_api.pos.documents import menu_items
from tamal_contracts import catalog as c
from tamal_contracts.common import ErrorCode, ErrorDetail, ErrorResponse
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, forbidden, not_found
from .session import Session, UserSession

log = logging.getLogger(__name__)
router = APIRouter()

TAG = "Menu"
MARKS = ("open_price", "sold_by_weight")
"""The fields this route changes today."""
_ALSO_TAKEN = frozenset({"version", "location_id"})

ONLY_MARKS_ES = (
    "Por ahora aquí solo se cambia si el platillo tiene precio abierto o se vende por peso."
)
CHANGED_ES = "Este platillo cambió desde que lo viste. Revísalo otra vez."

# The location the answer is read at, as the account (row-level security keeps it to the caller's
# locations): the one asked, else the item's own, else the first with a price in effect today.
_ANSWER_AT = """
select l.id from public.location l
where l.tenant_id = %(tenant)s
  and (%(asked)s::uuid is null or l.id = %(asked)s::uuid)
  and (%(asked)s::uuid is not null or %(own)s::uuid is null or l.id = %(own)s::uuid)
order by exists (
  select 1 from public.menu_item_price p
  where p.tenant_id = l.tenant_id and p.location_id = l.id and p.menu_item_id = %(item)s
    and p.effective_from <= app.business_today(l.id)
    and (p.effective_to is null or p.effective_to >= app.business_today(l.id))
) desc, l.id
limit 1"""


def _only_marks(body: c.MenuItemUpdate) -> None:
    others = sorted(body.model_fields_set - set(MARKS) - _ALSO_TAKEN)
    if others:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "Only open_price and sold_by_weight can be changed through this route for now.",
            ONLY_MARKS_ES,
            details=[ErrorDetail(field=f, message="not changed here yet") for f in others],
        )


def _answer_location(s: Session, item: UUID, asked: UUID | None) -> UUID:
    """Read after the change, so a refusal never depends on the location asked. A location the
    caller cannot see is the tenancy rule's `404`, and the request's rollback undoes the change."""
    own = s.conn.execute(
        "select location_id from public.menu_item where tenant_id = %s and id = %s",
        (s.caller.tenant_id, item),
    ).fetchone()
    if own is None:  # not there, another tenant's, or out of scope: the same answer
        raise not_found("menu item")
    args = {"tenant": s.caller.tenant_id, "asked": asked, "own": own[0], "item": item}
    row = s.conn.execute(_ANSWER_AT, args).fetchone()
    if row is None:  # a location out of scope: the same answer as an item out of scope
        raise not_found("menu item")
    location: UUID = row[0]
    return location


def _refused(s: Session, item: UUID) -> ApiError:
    """#470: a refused mark is a security event, logged with ids only (no names)."""
    log.warning(
        "menu_item.mark_refused tenant=%s user=%s role=%s item=%s request=%s",
        s.caller.tenant_id,
        s.caller.user_id,
        s.caller.role.value,
        item,
        s.request_id,
    )
    return forbidden()


@router.patch(
    "/menu/items/{id}",
    tags=[TAG],
    summary="Update a menu item",
    description="A new `price` starts today and never changes past sales.",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."},
        409: {"model": ErrorResponse, "description": "`version_conflict`: it changed meanwhile."},
    },
    **perm(P.catalog_write),
)
def update_menu_item(id: UUID, body: c.MenuItemUpdate, s: UserSession) -> c.MenuItem:
    if P.catalog_write not in s.caller.permissions:
        raise _refused(s, id)
    _only_marks(body)
    try:
        # It writes the audit row `menu_item.marked` itself when it changes the item.
        row: Any = s.conn.execute(
            "select outcome, version from app.set_menu_item_marks(%s, %s, %s, %s, %s)",
            (id, body.open_price, body.sold_by_weight, body.version, s.request_id),
        ).fetchone()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, id) from None
    except psycopg.errors.NoDataFound:
        raise not_found("menu item") from None
    outcome, version = row
    if outcome == "stale":
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            f"The menu item is at version {version}.",
            CHANGED_ES,
        )
    location = _answer_location(s, id, body.location_id)
    (item,) = menu_items(s.conn, s.caller.tenant_id, location, [id], unpriced=0)
    return item
