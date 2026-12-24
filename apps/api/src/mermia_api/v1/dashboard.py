"""TM-1111: `GET /v1/reports/dashboard`, the owner's home screen in one call.

The profit is NOT computed here: it is the income statement's total (`finance.read_statement`)
for the range and for the same-length range just before it, so the two screens always agree. Only
the tickets (closed, not voided, as `app.v_daily_sales` counts them) are read apart. Ranking dishes
(#1112) comes from `app.read_dish_performance`, on the income statement's cost basis;
`detected_losses` is the totals of `GET /v1/reports/losses` for the range (#210);
`open_alerts` is the count of `GET /v1/alerts` (#212).
"""

import calendar
import datetime as dt
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query

from tamal_contracts import finance as f
from tamal_contracts.common import MAX_CENTS
from tamal_contracts.losses import detected
from tamal_contracts.permissions import Permission as P

from .alerts import open_alerts
from .core import perm
from .errors import unavailable
from .finance import RETRY_AFTER, STATEMENT_TIMEOUT, log, read_statement
from .losses import read_losses
from .session import UserSession

router = APIRouter()
_PCT = Decimal("0.0001")
_PCT_MAX = Decimal("999.9999")


def clamp(cents: int) -> int:
    return max(-MAX_CENTS, min(MAX_CENTS, cents))


def previous_range(start: dt.date, end: dt.date) -> tuple[dt.date, dt.date]:
    """The window the figures are compared to (mirrored in the app's `summary.ts`; same test table).

    1. one day: the same weekday one week before;
    2. starts on a Monday and lasts up to 7 days: the same days one week before;
    3. starts on day 1 and stays in the month: the same day numbers of the previous month, clipped
       to that month's end;
    4. anything else: the same number of days just before `start`.
    """
    days = (end - start).days + 1
    week = dt.timedelta(days=7)
    if days == 1 or (start.weekday() == 0 and days <= 7):
        return start - week, end - week
    if start.day == 1 and (end.year, end.month) == (start.year, start.month):
        last = start - dt.timedelta(days=1)
        return last.replace(day=1), last.replace(
            day=min(end.day, calendar.monthrange(last.year, last.month)[1])
        )
    return start - dt.timedelta(days=days), start - dt.timedelta(days=1)


def _pct(q: Decimal) -> Decimal | None:
    """4 decimals; None past +-999.9999, which `Pct` cannot hold (as the SQL does)."""
    q = q.quantize(_PCT, ROUND_HALF_UP)
    return q if abs(q) <= _PCT_MAX else None


def change_pct(value: int, previous: int) -> Decimal | None:
    """Percent points against the size of `previous`; null when it is 0 (nothing to compare)."""
    if previous == 0:
        return None
    return _pct(Decimal(100) * (value - previous) / abs(previous))


def margin_pct(net_sales: int, gross_profit: int) -> Decimal | None:
    if net_sales <= 0:
        return None
    return _pct(Decimal(100) * gross_profit / net_sales)


def average(net_sales: int, tickets: int) -> int:
    """V1: net sales WITHOUT IVA over tickets (half up); the Resumen screen does not show it."""
    return 0 if tickets == 0 else (2 * net_sales + tickets) // (2 * tickets)


@dataclass(frozen=True)
class DishRow:
    """A dish sold in the range, as `app.read_dish_performance` gives it (centavos, net of IVA)."""

    menu_item_id: UUID
    name: str
    units: Decimal
    net_sales: int
    cost: int
    has_recipe: bool


TOP_N = 5


def _performance(d: DishRow) -> f.ItemPerformance:
    # A recipe that took no cost (an ingredient without price, a parked line, a recipe with no
    # lines) says nothing about the margin: it is treated as no recipe, never as a 0% food cost.
    costed = d.has_recipe and d.cost > 0
    margin = clamp(d.net_sales - d.cost) if costed else None
    pct = _pct(Decimal(100) * d.cost / d.net_sales) if costed and d.net_sales > 0 else None
    return f.ItemPerformance(
        menu_item_id=d.menu_item_id,
        name=d.name,
        units=d.units,
        net_sales=clamp(d.net_sales),
        margin=margin,
        food_cost_pct=pct,
    )


def rank_dishes(rows: list[DishRow]) -> tuple[list[f.ItemPerformance], list[f.ItemPerformance]]:
    """Top 5 by margin (highest first) and bottom 5 (lowest first); ties by name, then id.

    A dish with no recipe has no margin: never in the top, and in the bottom only after the dishes
    with a margin, to fill it up to 5.
    """
    items = [_performance(d) for d in rows]
    costed = [i for i in items if i.margin is not None]
    top = sorted(costed, key=lambda i: (-(i.margin or 0), i.name, i.menu_item_id))[:TOP_N]
    bottom = sorted(costed, key=lambda i: (i.margin or 0, i.name, i.menu_item_id))[:TOP_N]
    if len(bottom) < TOP_N:
        bottom += sorted(
            (i for i in items if i.margin is None), key=lambda i: (i.name, i.menu_item_id)
        )[: TOP_N - len(bottom)]
    return top, bottom


def _dishes(
    s: UserSession, start: dt.date, end: dt.date, location_id: UUID | None
) -> list[DishRow]:
    # finance.read, tenant and locations are checked in the function, as in the statement.
    try:
        s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
        rows = s.conn.execute(
            "select menu_item_id, name, units, net_sales, cost, has_recipe"
            " from app.read_dish_performance(%s, %s, %s)",
            (start, end, location_id),
        ).fetchall()
    except psycopg.errors.QueryCanceled:
        log.warning("dashboard: dishes ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    return [DishRow(r[0], r[1], r[2], int(r[3]), int(r[4]), bool(r[5])) for r in rows]


def _metric(value: int, previous: int) -> f.Metric:
    value, previous = clamp(value), clamp(previous)
    return f.Metric(value=value, previous=previous, change_pct=change_pct(value, previous))


def _tickets(s: UserSession, start: dt.date, end: dt.date, location_id: UUID | None) -> int:
    # The view reads under the caller's RLS (reports.read scope), so the scope is the database's.
    try:
        s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
        row = s.conn.execute(
            "select coalesce(sum(v.tickets), 0)::bigint from app.v_daily_sales v"
            " where v.business_date between %s and %s and app.can_see_location(v.location_id)"
            " and (%s::uuid is null or v.location_id = %s::uuid)",
            (start, end, location_id, location_id),
        ).fetchone()
    except psycopg.errors.QueryCanceled:
        log.warning("dashboard: tickets ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    return int(row[0]) if row else 0


@router.get(
    "/reports/dashboard",
    tags=["Reports"],
    summary="The owner's home screen in one call",
    description="Needs `finance.read`: it shows profit.",
    **perm(P.finance_read),
)
def get_dashboard(
    s: UserSession,
    start: Annotated[dt.date, Query(description="First business date, inclusive.")],
    end: Annotated[dt.date, Query(description="Last business date, inclusive.")],
    location_id: Annotated[
        UUID | None, Query(description="None = every location you can see.")
    ] = None,
) -> f.Dashboard:
    now = read_statement(s, start, end, location_id, f.Granularity.total).total
    p_start, p_end = previous_range(start, end)
    before = read_statement(s, p_start, p_end, location_id, f.Granularity.total).total
    n, b = now.lines, before.lines
    t_now = _tickets(s, start, end, location_id)
    t_before = _tickets(s, p_start, p_end, location_id)
    top, bottom = rank_dishes(_dishes(s, start, end, location_id))
    return f.Dashboard(
        location_id=location_id,
        start=start,
        end=end,
        net_sales=_metric(n.net_sales, b.net_sales),
        cost_of_goods=_metric(n.cost_of_goods, b.cost_of_goods),
        gross_margin_pct=f.PctMetric(
            value=margin_pct(n.net_sales, n.gross_profit),
            previous=margin_pct(b.net_sales, b.gross_profit),
        ),
        net_profit=_metric(n.net_profit, b.net_profit),
        tickets=f.CountMetric(value=t_now, previous=t_before),
        average_ticket=_metric(average(n.net_sales, t_now), average(b.net_sales, t_before)),
        top_items=top,
        bottom_items=bottom,
        open_alerts=open_alerts(s, location_id),
        detected_losses=detected(read_losses(s, start, end, location_id)),
        quality=now.quality,
    )
