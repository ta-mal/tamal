"""TM-180: the back office reads and writes recipes and sub-recipes on the real API
(docs/tamal/03-api-contract.md, the recipe routes; the mock is apps/mock-api `routes_erp.py`).

- Reads need `costing.read` (recipes and their lines are costing tables: TM-564), so a kitchen
  login that holds `inventory.read` only gets `403` here, as the contract and the mock say.
- `GET /v1/recipes` lists the version in effect on `as_of` (today at the business day) of each
  target, `target_kind` and `target_id` filter; `GET /v1/recipes/{id}` reads any version.
- `POST /v1/recipes` needs `inventory.write` on an account session, writes directly (a person's
  capture; `pending_change` stays for the AI) and answers `201`; `Idempotency-Key` replays the
  first answer. `migrations/20261213120000_recipe_writes.sql` has the rules: version = max + 1,
  `effective_from` null = today, a past date is `422`, the previous version is closed, a line
  with a prepared ingredient points at its sub-recipe, a cycle is `422`. A `recipe_version` that is
  not the one in effect today (0: none) is `409 version_conflict`, unless the recipe sent is the
  one already stored (`migrations/20261230170000_recipe_seen_version.sql`, #2231).
- A line reads back with the `qty` and `unit` captured (one the AI wrote has none: `qty_base` in
  the base unit); costs are today's (`app.recipe_cost`), null when a price is missing.
"""

import datetime as dt
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from tamal_contracts import inventory as inv
from tamal_contracts.common import ErrorCode, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, not_found
from .inventory import _RESPONSES, _create, _load
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .writes import IdempotencyKey

router = APIRouter()
TAG = "Inventory"
RECIPE_IN_USE_ES = "Esta receta está en uso."
RECIPE_CHANGED_ES = "Esta receta cambió desde que la viste. No se guardó."

# One recipe with its lines as JSON (decimals as text, so the wire keeps them exact). A line's
# cost is its share of one batch in centavos: a bought ingredient at its price of record and
# yield, a sub-recipe at its recipe of record's cost per unit. Both null without a price.
_RECIPE = """
select r.id, case when r.menu_item_id is not null then 'menu_item' else 'ingredient' end,
  coalesce(r.menu_item_id, r.produces_ingredient_id), coalesce(m.name, i.name, ''),
  r.recipe_version, coalesce(r.effective_from, r.created_at::date), r.effective_to,
  trim_scale(coalesce(r.yield_qty, 1))::text, r.status::text,
  coalesce((select jsonb_agg(jsonb_build_object(
      'id', rl.id, 'ingredient_id', li.id, 'qty', trim_scale(coalesce(rl.qty, rl.qty_base))::text,
      'unit', coalesce(rl.unit, li.base_unit::text), 'qty_base', trim_scale(rl.qty_base)::text,
      'yield_override_pct', trim_scale(rl.yield_override_pct)::text,
      'cost', case when rl.sub_recipe_id is not null then (
          select round(rl.qty_base * c.cost)::bigint
          from (select app.recipe_of_record(null, li.id, t.d) as sid) x,
            lateral app.recipe_cost(x.sid, t.d) c
          where x.sid is not null and c.complete)
        else (
          select round(rl.qty_base * p.unit_price_net * 100 * 100
                       / coalesce(rl.yield_override_pct, li.default_yield_pct))::bigint
          from app.price_of_record(li.id, t.d) p
          where coalesce(rl.yield_override_pct, li.default_yield_pct) > 0) end)
      order by rl.created_at, rl.id)
    from public.recipe_line rl
    left join public.recipe sr on sr.id = rl.sub_recipe_id
    join public.ingredient li on li.id = coalesce(rl.ingredient_id, sr.produces_ingredient_id)
    where rl.recipe_id = r.id), '[]'),
  (select round(c.cost / 100, 6) from app.recipe_cost(r.id, t.d) c where c.complete),
  r.version
from public.recipe r
left join public.menu_item m on m.id = r.menu_item_id
left join public.ingredient i on i.id = r.produces_ingredient_id
cross join (select app.business_today() as d) t
"""


def _recipe(r: tuple[Any, ...]) -> inv.Recipe:
    return inv.Recipe(
        id=r[0],
        target_kind=r[1],
        target_id=r[2],
        target_name=r[3],
        recipe_version=r[4],
        effective_from=r[5],
        effective_to=r[6],
        yield_qty=r[7],
        status=r[8],
        lines=r[9],
        cost_per_yield_unit=r[10],
        version=r[11],
    )


def _read_recipe(s: Session, id: UUID) -> inv.Recipe:
    found = _load(s, _RECIPE, _recipe, "r", "r.id = %s", id)
    if not found:
        raise not_found("recipe")
    return found[0]


@router.get(
    "/recipes",
    tags=[TAG],
    summary="List recipes",
    description="The version in effect on `as_of` of each target. Needs `costing.read`.",
    **perm(P.costing_read),
)
def list_recipes(
    s: UserSession,
    target_kind: Annotated[inv.RecipeTargetKind | None, Query()] = None,
    target_id: Annotated[UUID | None, Query()] = None,
    as_of: Annotated[
        dt.date | None, Query(description="The version in effect that day. None = today.")
    ] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[inv.Recipe]:
    s.require(P.costing_read)
    found = _load(
        s,
        _RECIPE,
        _recipe,
        "r",
        "r.id > %s and (%s::text is null or"
        " (case when r.menu_item_id is not null then 'menu_item' else 'ingredient' end) = %s)"
        " and (%s::uuid is null or coalesce(r.menu_item_id, r.produces_ingredient_id) = %s)"
        " and r.id = app.recipe_of_record(r.menu_item_id, r.produces_ingredient_id,"
        " coalesce(%s::date, t.d)) order by r.id limit %s",
        after(cursor),
        target_kind and target_kind.value,
        target_kind and target_kind.value,
        target_id,
        target_id,
        as_of,
        limit + 1,
    )
    return page(found, limit, lambda m: m.id)


@router.get(
    "/recipes/{id}",
    tags=[TAG],
    summary="Read a recipe",
    responses={404: _RESPONSES[404]},
    **perm(P.costing_read),
)
def get_recipe(id: UUID, s: UserSession) -> inv.Recipe:
    s.require(P.costing_read)
    return _read_recipe(s, id)


@router.post(
    "/recipes",
    tags=[TAG],
    status_code=201,
    summary="Create a recipe or a new version of one",
    description="Past sales keep the version they were sold with. A recipe that contains itself "
    "is refused (422).",
    response_model=inv.Recipe,
    responses=_RESPONSES,
    **perm(P.inventory_write),
)
def upsert_recipe(
    body: inv.RecipeUpsert, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    try:
        return _create(
            s,
            "recipe",
            "upsert_recipe",
            body,
            idempotency_key,
            "POST /v1/recipes",
            _read_recipe,
            RECIPE_IN_USE_ES,
        )
    except psycopg.DatabaseError as exc:
        if exc.sqlstate != "TM409":  # the function's "not the recipe you saw" (#2231)
            raise
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            "The recipe changed since it was read.",
            RECIPE_CHANGED_ES,
        ) from None
