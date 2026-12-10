"""#462: the back office changes a menu item's price-check marks (docs/tamal/03-api-contract.md,
the menu routes and section 5.1 `price_changed`; the mock is apps/mock-api `routes_core.py`).

- `PATCH /v1/menu/items/{id}` takes the contract's `MenuItemUpdate` and answers `MenuItem`, as
  the mock does. For now it changes only `open_price` and `sold_by_weight`: a body that sets any
  other field (but `version` and `location_id`) answers `422 validation_error` and changes nothing.
  TODO: #463 the rest of the menu write route (name, price, category and the other fields).
- Account session only, with `catalog.write` (owner, admin, manager): `app.set_menu_item_marks`
  checks the membership, the item's tenant and location, and refuses a manager whose locations do
  not cover an item every location sells. Never a PIN session and never the WhatsApp agent's tools:
  any agent tool for it goes through `propose_change`.
- A change writes one audit row, `menu_item.marked`, with the marks before and after. The same
  value again changes nothing and writes none. A `version` that is not the item's answers `409
  version_conflict`.
- The answer is the item as a device at `location_id` sees it (the location in the body; else the
  item's own; else the first of the caller's locations where it has a price today), read as the
  account. `price` is 0 when it has no price in effect there today.
"""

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
from .writes import audit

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
    own = s.conn.execute(
        "select location_id from public.menu_item where tenant_id = %s and id = %s",
        (s.caller.tenant_id, item),
    ).fetchone()
    if own is None:  # not there, another tenant's, or out of scope: the same answer
        raise not_found("menu item")
    args = {"tenant": s.caller.tenant_id, "asked": asked, "own": own[0], "item": item}
    row = s.conn.execute(_ANSWER_AT, args).fetchone()
    if row is None:  # TODO: #470 answer this after the permission check, as "menu item"
        raise not_found("location")
    location: UUID = row[0]
    return location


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
    s.require(P.catalog_write)
    _only_marks(body)
    location = _answer_location(s, id, body.location_id)
    try:
        row: Any = s.conn.execute(
            """select outcome, was_open_price, was_sold_by_weight, open_price, sold_by_weight,
                      version
               from app.set_menu_item_marks(%s, %s, %s, %s)""",
            (id, body.open_price, body.sold_by_weight, body.version),
        ).fetchone()
    except psycopg.errors.InsufficientPrivilege:  # TODO: #470 log the refusal as a security event
        raise forbidden() from None
    except psycopg.errors.NoDataFound:
        raise not_found("menu item") from None
    outcome, was_open, was_weighed, is_open, is_weighed, version = row
    if outcome == "stale":
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            f"The menu item is at version {version}.",
            CHANGED_ES,
        )
    if outcome == "changed":  # TODO: #470 write this row inside app.set_menu_item_marks
        audit(
            s,
            "menu_item.marked",
            "menu_item",
            id,
            before={"open_price": was_open, "sold_by_weight": was_weighed},
            after={"open_price": is_open, "sold_by_weight": is_weighed},
        )
    (item,) = menu_items(s.conn, s.caller.tenant_id, location, [id], unpriced=0)
    return item
