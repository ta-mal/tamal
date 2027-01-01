"""#2168 (proposed, recommended default; #1991): the closed bills of a corte that still owe.

A closed bill can still owe: a dish another tablet rang after it was charged and closed (the
server keeps it and flags the order `sync_conflict`), or a take-out handed out with "Entregar
sin cobrar". Its sale counts in `net_sales` and only what was paid is in the money, so the corte
lists it, "Cuentas cerradas con saldo", for the manager to charge or write off.

- `owing_orders`: one row each (`OwingOrder`) of the shift's closed tickets whose `totals.due`
  is above 0 and that have no standing walkout (#1994, `walkout.standing_walkout`: that bill is
  listed under "Se fueron sin pagar" only), by `closed_at` then id, read as the order is now.
  At most `SHIFT_REPORT_LIST_MAX` rows, the biggest `due` kept (the earlier of equal ones), still
  in order. In no sum of the money.

The tablet's `apps/app/src/local/corteOwingOrders.ts` is the same rule, on the shared vectors
(`packages/api-contracts/vectors/shift_report.json`).
"""

from collections.abc import Iterable, Sequence

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX, Order, OrderStatus, OwingOrder
from tamal_pos_core.handed_out import handed_out_at
from tamal_pos_core.money_cap import capped
from tamal_pos_core.walkout import standing_walkout


def owing_orders_of(closed: Iterable[Order]) -> list[OwingOrder]:
    """Every closed bill of `closed` (the shift's closed tickets) that still owes."""
    rows = [
        OwingOrder(
            order_id=o.id, folio=o.folio, channel=o.channel, table_label=o.table_label,
            name=o.name, closed_at=o.closed_at, total=o.totals.total, paid=o.totals.paid,
            due=o.totals.due, handed_out=handed_out_at(o) is not None,
        )
        for o in closed
        if o.status is OrderStatus.closed and o.totals.due > 0 and standing_walkout(o) is None
    ]  # fmt: skip
    return sorted(
        rows,
        key=lambda r: (instant_ms(r.closed_at) if r.closed_at is not None else 0, str(r.order_id)),
    )


def kept_owing_orders(rows: Sequence[OwingOrder]) -> list[OwingOrder]:
    """At most `SHIFT_REPORT_LIST_MAX` rows: the biggest `due` (the earlier of equal ones), still
    in their own order."""
    if len(rows) <= SHIFT_REPORT_LIST_MAX:
        return list(rows)
    ranked = sorted(range(len(rows)), key=lambda i: (-rows[i].due, i))
    keep = set(ranked[:SHIFT_REPORT_LIST_MAX])
    return [row for i, row in enumerate(rows) if i in keep]


def owing_orders_due(rows: Iterable[OwingOrder]) -> int:
    """What every closed bill still owes, at most the money cap."""
    return min(MAX_CENTS, capped(row.due for row in rows))
