"""#1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90): the voids of
business days, one row each (`GET /v1/reports/voids`; "Cancelaciones" in a manager's "Ventas de
hoy" on the tablet).

- **Which days**: an order's `business_date`, set by the server from the location's time zone and
  `business_day_cutoff`, as `day_sales`. Never a device's clock.
- **Which voids**: those the corte counts (`corte_voids.counted_voids`): a dish taken off after a
  station got it, on any bill of those days, open, closed or cancelled, so a void shows the
  moment it syncs and stays after the bill is paid. A carried copy of a joined bill is counted
  once, as the corte does (every bill of the days is `known`).
- **Each row** is the corte's `VoidItem` (dish, units, gross, reason, made or not, who, who
  allowed it, when) with the bill's table, read from the set-once void alone, so any order of
  arrival ends the same.

`count` and `amount` cover every void; `items` keeps the most recent `VOIDS_REPORT_LIST_MAX`,
oldest first. Pure: no clock, no database.
"""

import datetime as dt
from collections.abc import Iterable, Mapping
from uuid import UUID

from tamal_contracts.finance import VOIDS_REPORT_LIST_MAX, DayVoid, VoidsReport
from tamal_contracts.pos import Order
from tamal_pos_core.corte_detail import void_items
from tamal_pos_core.money_cap import capped

UNKNOWN_NAME = "?"
"""The name of a person `names` does not have."""


def day_voids(
    orders: Iterable[Order],
    *,
    location_id: UUID,
    start: dt.date,
    end: dt.date,
    names: Mapping[UUID, str] | None = None,
) -> VoidsReport:
    """The voids of the orders of business dates `start` to `end` among `orders` (one
    location's; see the module), with the name of everyone a listed row names."""
    ours = [o for o in orders if start <= o.business_date <= end]
    tables = {o.id: o.table_label for o in ours}
    rows = [
        DayVoid(**v.model_dump(), table_label=tables.get(v.order_id))
        for v in void_items(ours, ours)
    ]
    kept = rows[-VOIDS_REPORT_LIST_MAX:]
    people = {v.by for v in kept} | {v.authorized_by for v in kept if v.authorized_by}
    known = names or {}
    return VoidsReport(
        location_id=location_id,
        start=start,
        end=end,
        count=len(rows),
        amount=capped(v.amount for v in rows),
        items=kept,
        items_omitted=len(rows) - len(kept),
        staff_names={who: known.get(who, UNKNOWN_NAME) for who in people},
    )


def people_of(orders: Iterable[Order]) -> set[UUID]:
    """Everyone a void among `orders` may name: who took it off and who allowed it."""
    found: set[UUID] = set()
    for o in orders:
        for line in o.lines:
            if line.void is not None:
                found.add(line.void.by)
                if line.void.authorized_by is not None:
                    found.add(line.void.authorized_by)
    return found
