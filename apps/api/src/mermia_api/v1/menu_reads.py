"""#463: the back office reads menu items on the real API (docs/tamal/03-api-contract.md, the menu
routes; the mock is apps/mock-api `routes_core.py`).

- `GET /v1/menu/items` and `GET /v1/menu/items/{id}` need `catalog.read`, as the contract says
  (every role holds it: the tablets already show everyone the menu). Account session only.
- Read as the account, so row-level security keeps them to the caller's tenant and locations. An
  item is shown as a device at a location sees it (`mermia_api.pos.documents.menu_items`): the
  location asked, else the item's own, else the first of the caller's locations where it has a price
  today. `price` is 0 when it has no price in effect there today. Imported modifiers (kind
  `modifier`) are not menu items here.
- An item of one location is not shown at another: asked there, it is `404` "menu item", as an item
  out of scope. A location the caller cannot see is `404` too.
"""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query

from mermia_api.pos.documents import menu_items
from tamal_contracts import catalog as c
from tamal_contracts.common import ErrorResponse, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import not_found
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession

router = APIRouter()
TAG = "Menu"

# The location the item is read at, as the account (row-level security keeps it to the caller's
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

_LIST = """
select i.id from public.menu_item i
where i.tenant_id = %(tenant)s and i.kind <> 'modifier' and i.id > %(after)s
  and (i.location_id is null or i.location_id = %(location)s)
  and (%(category)s::uuid is null or i.category_id = %(category)s::uuid)
  and (%(q)s::text is null or strpos(lower(i.name), lower(%(q)s::text)) > 0)
  and (%(inactive)s or i.is_active)
order by i.id
limit %(limit)s"""


def answer_location(s: Session, item: UUID, asked: UUID | None) -> UUID:
    """Where the item is read: after a write, so a refusal never depends on the location asked. A
    location the caller cannot see, or another location than an item's own, is the tenancy rule's
    `404`, and a write's rollback undoes the change."""
    own = s.conn.execute(
        "select location_id from public.menu_item"
        " where tenant_id = %s and id = %s and kind <> 'modifier'",
        (s.caller.tenant_id, item),
    ).fetchone()
    if own is None:  # not there, another tenant's, or out of scope: the same answer
        raise not_found("menu item")
    if asked is not None and own[0] is not None and asked != own[0]:
        raise not_found("menu item")  # another location's own item
    args = {"tenant": s.caller.tenant_id, "asked": asked, "own": own[0], "item": item}
    row = s.conn.execute(_ANSWER_AT, args).fetchone()
    if row is None:  # a location out of scope: the same answer as an item out of scope
        raise not_found("menu item")
    location: UUID = row[0]
    return location


def _with_targets(s: Session, items: list[c.MenuItem]) -> list[c.MenuItem]:
    """#1236: the dish's own food-cost target (the POS reader does not carry it)."""
    rows = s.conn.execute(
        "select id, target_food_cost_pct from public.menu_item"
        " where tenant_id = %s and id = any(%s)",
        (s.caller.tenant_id, [i.id for i in items]),
    ).fetchall()
    own = {r[0]: r[1] for r in rows}
    return [i.model_copy(update={"target_food_cost_pct": own.get(i.id)}) for i in items]


def read_item(s: Session, item: UUID, asked: UUID | None) -> c.MenuItem:
    location = answer_location(s, item, asked)
    (found,) = _with_targets(
        s, menu_items(s.conn, s.caller.tenant_id, location, [item], unpriced=0)
    )
    return found


def _list_location(s: Session, asked: UUID | None) -> UUID | None:
    row: Any = s.conn.execute(
        "select id from public.location where tenant_id = %s"
        " and (%s::uuid is null or id = %s::uuid) order by id limit 1",
        (s.caller.tenant_id, asked, asked),
    ).fetchone()
    if row is None and asked is not None:
        raise not_found("location")
    return None if row is None else row[0]


@router.get(
    "/menu/items",
    tags=[TAG],
    summary="List menu items",
    description="`price` is the one in effect at `location_id` today.",
    responses={404: {"model": ErrorResponse, "description": "`not_found`: no such location."}},
    **perm(P.catalog_read),
)
def list_menu_items(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    category_id: Annotated[UUID | None, Query()] = None,
    q: Annotated[str | None, Query(description="Search by name.")] = None,
    include_inactive: bool = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[c.MenuItem]:
    """The items sold at `location_id` (else the caller's first location): its own and those every
    location sells, archived ones only with `include_inactive`."""
    s.require(P.catalog_read)
    location = _list_location(s, location_id)
    if location is None:  # the caller sees no location: nothing is sold anywhere it sees
        return Page[c.MenuItem](items=[], next_cursor=None)
    args = {
        "tenant": s.caller.tenant_id,
        "after": after(cursor),
        "location": location,
        "category": category_id,
        "q": q or None,
        "inactive": include_inactive,
        "limit": limit + 1,
    }
    ids = [r[0] for r in s.conn.execute(_LIST, args).fetchall()]
    rows = _with_targets(s, menu_items(s.conn, s.caller.tenant_id, location, ids, unpriced=0))
    return page(rows, limit, lambda m: m.id)


@router.get(
    "/menu/items/{id}",
    tags=[TAG],
    summary="Read a menu item",
    responses={
        404: {"model": ErrorResponse, "description": "`not_found`: not there, or not yours."}
    },
    **perm(P.catalog_read),
)
def get_menu_item(
    id: UUID, s: UserSession, location_id: Annotated[UUID | None, Query()] = None
) -> c.MenuItem:
    s.require(P.catalog_read)
    return read_item(s, id, location_id)
