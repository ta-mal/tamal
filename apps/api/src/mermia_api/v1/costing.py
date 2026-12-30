"""TM-188: the back office reads what each dish costs on the real API
(docs/tamal/03-api-contract.md, the costing routes; the mock is apps/mock-api `routes_erp.py`).

- Both routes need `costing.read` (an account session; 403 first), and the location must be the
  caller's (`404` otherwise, as another tenant's dish). `GET /v1/costing/dishes` lists the dishes
  with a menu price at the location on the business day; `as_of` of the detail defaults to that day.
- Nothing is computed here: `app.dish_costs`
  (migrations/20261230150000_dish_costs_current_price.sql) takes the net price from the menu price
  of that day, and the cost from the day's `dish_cost_snapshot` or, when a dish with a recipe has
  none yet, from the engine. It says `missing` (cost null, never 0) for a dish without a recipe or
  with an unpriced line.
  The target is the dish's effective one (#1236): its own, else its category's, else the
  restaurant's `target_food_cost_pct`, with `target_source` saying which; the suggested price
  (only when over target) is rounded up to the step of `app.price_step_cents()`.
- `margin_after_card_fee` = net price - cost - the card fee (menu price x `card_fee_pct` x
  `app.card_fee_iva_factor()`, the IVA the bank charges on its fee), as if every sale were card.
"""

import datetime as dt
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query

from tamal_contracts import finance as f
from tamal_contracts.common import ErrorCode, ErrorDetail, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, not_found
from .inventory import _RESPONSES
from .pages import CursorParam, Limit, after, page
from .session import UserSession
from .stock import LocationId, _needs, _see_location

router = APIRouter()
TAG = "Costing"

_DISH = """
select d.menu_item_id, d.name, d.category_id, d.price, d.price_net, d.cost, d.food_cost_pct,
  d.margin, d.target, d.over_target, d.suggested_price, d.confidence, d.recipe_id,
  d.margin_after_card_fee, d.target_source
from app.dish_costs(%(loc)s, coalesce(%(as_of)s::date, app.business_today(%(loc)s)), %(item)s) d
where d.menu_item_id > %(after)s and (%(category)s::uuid is null or d.category_id = %(category)s)
  and (%(over)s::boolean is null or d.over_target = %(over)s)
order by d.menu_item_id limit %(limit)s
"""


def _dish(r: tuple[Any, ...]) -> f.DishCost:
    return f.DishCost(
        menu_item_id=r[0],
        name=r[1],
        category_id=r[2],
        price=r[3],
        price_net=r[4],
        cost=r[5],
        food_cost_pct=r[6],
        margin=r[7],
        margin_after_card_fee=r[13],
        target_food_cost_pct=r[8],
        target_source=r[14],
        over_target=r[9],
        suggested_price=r[10],
        confidence=r[11],
    )


@router.get(
    "/costing/dishes",
    tags=[TAG],
    summary="Cost, food cost % and margin of every dish",
    description="Today's cost of each dish with a price at the location. A dish with no recipe, "
    "or with an unpriced ingredient, is `missing` with a null cost. Needs `costing.read`.",
    responses={404: _RESPONSES[404]},
    dependencies=[_needs(P.costing_read)],
    **perm(P.costing_read),
)
def list_dish_costs(
    location_id: LocationId,
    s: UserSession,
    category_id: Annotated[UUID | None, Query()] = None,
    over_target: Annotated[
        bool | None, Query(description="Only dishes above the target food cost.")
    ] = None,
    limit: Limit = 200,
    cursor: CursorParam = None,
) -> Page[f.DishCost]:
    s.require(P.costing_read)
    _see_location(s, location_id)
    rows = s.conn.execute(
        _DISH,
        {
            "loc": location_id,
            "as_of": None,
            "item": None,
            "after": after(cursor),
            "category": category_id,
            "over": over_target,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([_dish(r) for r in rows], limit, lambda x: x.menu_item_id)


@router.get(
    "/costing/dishes/{menu_item_id}",
    tags=[TAG],
    summary="Where a dish's cost comes from",
    description="The dish's cost and its recipe lines on `as_of` (None = today). "
    "Needs `costing.read`.",
    responses={404: _RESPONSES[404], 422: _RESPONSES[422]},
    dependencies=[_needs(P.costing_read)],
    **perm(P.costing_read),
)
def get_dish_cost(
    menu_item_id: UUID,
    location_id: LocationId,
    s: UserSession,
    as_of: Annotated[dt.date | None, Query(description="None = today.")] = None,
) -> f.DishCostDetail:
    s.require(P.costing_read)
    _see_location(s, location_id)
    today = s.conn.execute("select app.business_today(%s)", (location_id,)).fetchone()
    business_day: dt.date = today[0]  # type: ignore[index]
    day = as_of or business_day
    if day > business_day:
        raise ApiError(
            422,
            ErrorCode.validation_error,
            "as_of is after the business day: nothing is costed for the future.",
            "La fecha no puede ser posterior a hoy.",
            [ErrorDetail(field="as_of", message="after the business day")],
        )
    rows = s.conn.execute(
        _DISH,
        {
            "loc": location_id,
            "as_of": day,
            "item": menu_item_id,
            "after": after(None),
            "category": None,
            "over": None,
            "limit": 1,
        },
    ).fetchall()
    if not rows:
        raise not_found("menu item")
    components = s.conn.execute(
        "select ingredient_id, name, qty_base, base_unit, unit_cost, cost, share_pct,"
        " price_changed_on, is_prepared from app.dish_cost_components(%s, %s)",
        (menu_item_id, day),
    ).fetchall()
    return f.DishCostDetail(
        **_dish(rows[0]).model_dump(),
        recipe_id=rows[0][12],
        as_of=day,
        components=[
            f.CostComponent(
                ingredient_id=c[0],
                name=c[1],
                qty_base=c[2],
                base_unit=c[3],
                unit_cost=c[4],
                cost=c[5],
                share_pct=c[6],
                price_changed_on=c[7],
                is_prepared=c[8],
            )
            for c in components
        ],
    )
