"""TM-1111: `GET /v1/reports/dashboard`, the owner's home screen in one call.

The profit is NOT computed here: it is the income statement's total (`finance.read_statement`)
for the range and for the same-length range just before it, so the two screens always agree. Only
the tickets (closed, not voided, as `app.v_daily_sales` counts them) are read apart. Ranking dishes
is #1112 (`top_items` and `bottom_items` are empty until then), `detected_losses` waits for
counts, and `open_alerts` for alerts.
"""

import datetime as dt
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from tamal_contracts import finance as f
from tamal_contracts.common import MAX_CENTS
from tamal_contracts.permissions import Permission as P

from .core import perm
from .finance import read_statement
from .session import UserSession

router = APIRouter()
_PCT = Decimal("0.0001")


def clamp(cents: int) -> int:
    return max(-MAX_CENTS, min(MAX_CENTS, cents))


def previous_range(start: dt.date, end: dt.date) -> tuple[dt.date, dt.date]:
    """The same number of days, ending the day before `start`."""
    days = (end - start).days + 1
    return start - dt.timedelta(days=days), start - dt.timedelta(days=1)


def change_pct(value: int, previous: int) -> Decimal | None:
    """Percent points against the size of `previous`; null when it is 0 (nothing to compare)."""
    if previous == 0:
        return None
    return (Decimal(100) * (value - previous) / abs(previous)).quantize(_PCT, ROUND_HALF_UP)


def margin_pct(net_sales: int, gross_profit: int) -> Decimal | None:
    if net_sales <= 0:
        return None
    return (Decimal(100) * gross_profit / net_sales).quantize(_PCT, ROUND_HALF_UP)


def average(net_sales: int, tickets: int) -> int:
    return 0 if tickets == 0 else (2 * net_sales + tickets) // (2 * tickets)  # half up, integers


def _metric(value: int, previous: int) -> f.Metric:
    value, previous = clamp(value), clamp(previous)
    return f.Metric(value=value, previous=previous, change_pct=change_pct(value, previous))


def _tickets(s: UserSession, start: dt.date, end: dt.date, location_id: UUID | None) -> int:
    row = s.conn.execute(
        "select coalesce(sum(v.tickets), 0)::bigint from app.v_daily_sales v"
        " where v.business_date between %s and %s and app.can_see_location(v.location_id)"
        " and (%s::uuid is null or v.location_id = %s::uuid)",
        (start, end, location_id, location_id),
    ).fetchone()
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
        top_items=[],
        bottom_items=[],
        open_alerts=0,
        detected_losses=None,
        quality=now.quality,
    )
