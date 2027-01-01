"""TM-210: `GET /v1/reports/losses`, the money lost between two days (docs/tamal/03-api-contract.md
section 4). This only reads the facts; `tamal_contracts.losses` adds them up, for the mock too.

- `finance.read`, as the rest of Resumen, and `costing.read`: its lines are costs, and row-level
  security keeps the ledger and the prices to it. Every role with the first has the second.
- Everything is read as the caller, so another tenant's rows, or a branch out of the account's
  scope, are never there. A purchase is read through its movements: they have the branch's policy.
- The days are business days: a count's is the one its branch was in when it closed.
"""

import datetime as dt
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query

from tamal_contracts import finance as f
from tamal_contracts.common import ErrorCode, ErrorDetail
from tamal_contracts.losses import Bought, Counted, Wasted, losses
from tamal_contracts.permissions import Permission as P
from tamal_contracts.variance import over_tolerance

from .core import perm
from .errors import ApiError, unavailable
from .finance import RETRY_AFTER, STATEMENT_TIMEOUT, _need, log
from .inventory import _RESPONSES
from .session import Session, UserSession
from .stock import _see_location

router = APIRouter()

_LOCATIONS = """
select id from public.location
where tenant_id = %(tenant)s and app.can_see_location(id)
  and (%(loc)s::uuid is null or id = %(loc)s)
order by name, id
"""

# As `GET /v1/inventory/counts/{id}/variance`: the difference is the sum of the count's movements.
_COUNTED = """
with k as materialized (
  select c.id, c.tenant_id, c.location_id, c.closed_at
  from public.stock_count c
  join public.location p on p.tenant_id = c.tenant_id and p.id = c.location_id
  where c.tenant_id = %(tenant)s and c.status = 'closed'
    and (%(loc)s::uuid is null or c.location_id = %(loc)s)
    and ((c.closed_at at time zone p.timezone) - p.business_day_cutoff::interval)::date
      between %(start)s and %(end)s
), m as (
  select s.source_id, s.ingredient_id, sum(s.qty_delta) as qty, sum(s.value)::bigint as value
  from k join public.stock_movement s on s.tenant_id = k.tenant_id
    and s.source_type = 'stock_count' and s.source_id = k.id and s.kind = 'count_adjustment'
  group by s.source_id, s.ingredient_id
)
select k.location_id, k.id, k.closed_at, i.id, i.name, i.base_unit::text,
  coalesce(m.qty, 0), case when x.unit_cost is not null then coalesce(m.value, 0) end,
  l.counted_qty, coalesce(il.tolerance_pct, (t.settings ->> 'variance_tolerance_pct')::numeric, 3)
from k
join public.tenant t on t.id = k.tenant_id
join public.stock_count_line l
  on l.tenant_id = k.tenant_id and l.count_id = k.id and l.counted_qty is not null
join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
left join public.stock_count_expected x on x.tenant_id = l.tenant_id and x.count_line_id = l.id
left join public.ingredient_location il on il.tenant_id = l.tenant_id
  and il.ingredient_id = l.ingredient_id and il.location_id = k.location_id
left join m on m.source_id = k.id and m.ingredient_id = l.ingredient_id
"""

# The income statement's waste (`app.income_statement_days`), by entry: undone, it adds up to 0.
_WASTED = """
select m.location_id, i.id, i.name, i.base_unit::text, min(m.created_at), - sum(m.qty_delta),
  - sum(m.value)::bigint
from public.stock_movement m
join public.ingredient i on i.tenant_id = m.tenant_id and i.id = m.ingredient_id
where m.tenant_id = %(tenant)s and m.kind = 'waste'
  and m.business_date between %(start)s and %(end)s
  and m.location_id = any(%(places)s)  -- named, so the index by branch and day serves it
group by m.location_id, i.id, i.name, i.base_unit, m.source_type, m.source_id
having sum(m.value) <> 0
"""

# The cost each standing purchase set (a cancelled one has none) and the one it replaced. A purchase
# is compared with the last cost set before it, a receipt of the same morning too (`source_ref`
# tells it from a cost typed by hand: both have `entered_by`). An invoice after a cost typed that
# day did not become the cost, so it raised nothing and nothing is compared with it.
_BOUGHT = """
with b as materialized (
  select m.location_id, d.id as purchase_id, least(d.document_date, m.business_date) as day,
    m.created_at, i.id as ingredient_id, i.name, i.base_unit::text, sum(m.qty_delta) as qty,
    sum(m.value)::bigint as paid
  from public.purchase_doc d
  join public.purchase_line l on l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id
  join public.stock_movement m on m.tenant_id = d.tenant_id and m.source_type = 'purchase'
    and m.source_line_id = l.id and m.kind = 'purchase' and m.value > 0
  join public.ingredient i on i.tenant_id = m.tenant_id and i.id = m.ingredient_id
  where d.tenant_id = %(tenant)s and d.status = 'confirmed' and d.reverses_purchase_id is null
    and d.document_date >= %(start)s
    and least(d.document_date, m.business_date) between %(start)s and %(end)s
    and (%(loc)s::uuid is null or m.location_id = %(loc)s)
  group by m.location_id, d.id, d.document_date, m.business_date, m.created_at, i.id, i.name,
    i.base_unit
), price as (
  select ingredient_id, source_ref, unit_price_net, effective_from, created_at, entered_by,
    bool_or(entered_by is not null and coalesce(source_ref, '') not like 'purchase:%%')
      over (partition by ingredient_id, effective_from order by created_at) as typed
  from public.ingredient_price
  where tenant_id = %(tenant)s and source <> 'benchmark'
    and ingredient_id in (select ingredient_id from b)
), cost as (
  select *, lag(unit_price_net) over (
    partition by ingredient_id order by effective_from, created_at, entered_by is not null
  ) as was
  from price where entered_by is not null or not typed
)
select b.*, c.was, c.unit_price_net
from b join cost c on c.ingredient_id = b.ingredient_id
  and c.source_ref = 'purchase:' || b.purchase_id
where c.was is not null
"""


def _counted(r: tuple[Any, ...]) -> Counted:
    difference, counted, tolerance = r[6], r[8], r[9]
    over = over_tolerance(counted - difference, difference, tolerance)
    return Counted(*(*r[:8], over))


def read_losses(s: Session, start: dt.date, end: dt.date, location_id: UUID | None) -> f.LossReport:
    args: dict[str, Any] = {
        "tenant": s.caller.tenant_id,
        "loc": location_id,
        "start": start,
        "end": end,
    }
    try:
        s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
        places = [r[0] for r in s.conn.execute(_LOCATIONS, args)]
        args["places"] = places
        counted, wasted, bought = (
            s.conn.execute(sql, args).fetchall() for sql in (_COUNTED, _WASTED, _BOUGHT)
        )
    except psycopg.errors.QueryCanceled:
        log.warning("losses: ran past %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    return losses(
        location_id,
        start,
        end,
        places,
        [_counted(r) for r in counted],
        [Wasted(*r) for r in wasted],
        [Bought(*r) for r in bought],
    )


def check_range(start: dt.date, end: dt.date) -> None:
    """As the income statement's."""
    hint = (
        "La fecha final no puede ser anterior a la inicial." if end < start
        else "Pide como máximo 366 días." if (end - start).days >= 366 else None
    )  # fmt: skip
    if hint is not None:
        raise ApiError(
            422, ErrorCode.validation_error, "The date range is not valid.", hint,
            details=[ErrorDetail(field="end", message="refused")],
        )  # fmt: skip


@router.get(
    "/reports/losses",
    tags=["Reports"],
    summary="Money lost: missing in counts, wasted, and paid over the cost before a rise",
    description="Each peso once. Needs `finance.read` and, for the costs of its lines, "
    "`costing.read`. `total` is null while no location closed a count in these days.",
    responses={404: _RESPONSES[404], 422: _RESPONSES[422]},
    **perm(P.finance_read),
)
def get_losses(
    s: UserSession,
    start: Annotated[dt.date, Query(description="First business date, inclusive.")],
    end: Annotated[dt.date, Query(description="Last business date, inclusive.")],
    location_id: Annotated[
        UUID | None, Query(description="None = every location you can see.")
    ] = None,
) -> f.LossReport:
    _need(s, P.finance_read, "losses")
    _need(s, P.costing_read, "losses")
    check_range(start, end)
    if location_id is not None:
        _see_location(s, location_id)
    return read_losses(s, start, end, location_id)
