"""#1822 (proposed, recommended default "mesas-abiertas"): the tables still open at a corte.

A corte is read at its cut: the shift's close (`Shift.close.at`), or now while the shift is
open. An order is open at the cut when it was opened by then, is not merged into another, and
its latest `closed`, `cancelled` or `reopened` event by then (by instant to the millisecond, then
id) is a reopen, or it has none and it had not ended by then (`closed_at`, `cancelled_at`; an
order still open has not). While the shift is open: an order whose `status` is open. So the
corte of a closed shift reads the same after a table it left open closes in a later shift.

- `paid_on_open_orders`: the payments in the shift's money of orders open at the cut whose sale
  is not one of the shift's closed tickets (`paid_not_in_sales`); "Cobros a cuenta de mesas
  abiertas" on the corte, never "de otros cortes".
- `open_orders`: one row each (`OpenOrder`), by `opened_at` then id; `paid` is every live
  payment taken by the cut (a payment reversed after the cut is still live then), `total` the
  order's now, `due` what is left of it, never below 0. At most `SHIFT_REPORT_LIST_MAX` rows, the
  biggest `due` kept (the earlier of equal ones), still in order. In no sum of the money.

The tablet's `apps/app/src/local/corteOpenOrders.ts` is the same rule, on the shared vectors
(`packages/api-contracts/vectors/shift_report.json`).
"""

import datetime as dt
from collections.abc import Iterable, Sequence

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import (
    SHIFT_REPORT_LIST_MAX,
    OpenOrder,
    Order,
    OrderEventKind,
    OrderStatus,
    Payment,
    Shift,
)
from tamal_pos_core.change_method import change_pairs
from tamal_pos_core.money_cap import capped

_STATES = frozenset({OrderEventKind.closed, OrderEventKind.cancelled, OrderEventKind.reopened})


def corte_cut(shift: Shift) -> dt.datetime | None:
    """When the corte is read: the shift's close, else None (open: now)."""
    return None if shift.close is None else shift.close.at


def open_at(order: Order, cut: dt.datetime | None) -> bool:
    """Whether `order` was open at the corte's `cut` (None: now)."""
    # TODO: #1828 judge a merge by its `merged_out` event's time against the cut.
    if order.merged_into_order_id is not None:
        return False
    if cut is None:
        return order.status is OrderStatus.open
    limit = instant_ms(cut)
    if instant_ms(order.opened_at) > limit:
        return False
    states = [e for e in order.events if e.kind in _STATES and instant_ms(e.at) <= limit]
    if states:
        last = max(states, key=lambda e: (instant_ms(e.at), str(e.id)))
        return last.kind is OrderEventKind.reopened
    if order.status is OrderStatus.open:
        return True
    ended = order.closed_at if order.status is OrderStatus.closed else order.cancelled_at
    return ended is None or instant_ms(ended) > limit


def _paid_by(order: Order, cut: dt.datetime | None) -> int:
    """Every payment of `order` live at the cut: taken by then and not reversed by then. A
    "Cambiar forma de pago"'s new payment (#1829) carries the replaced one's `created_at`, so it
    is taken when the replaced one's reversal was: before that the replaced one is the live one."""
    if cut is None:
        return capped(pay.amount for pay in order.payments if pay.reversal is None)
    limit = instant_ms(cut)
    pairs = change_pairs(order)

    def taken(pay: Payment) -> dt.datetime:
        old = pairs.get(pay.id)
        return old.reversal.at if old is not None and old.reversal is not None else pay.created_at

    return capped(
        pay.amount
        for pay in order.payments
        if instant_ms(taken(pay)) <= limit
        and (pay.reversal is None or instant_ms(pay.reversal.at) > limit)
    )


def open_orders_of(shift: Shift, orders: Iterable[Order]) -> list[OpenOrder]:
    """Every order of the shift's location open at its cut, by `opened_at` then id."""
    cut = corte_cut(shift)
    rows: list[OpenOrder] = []
    for o in orders:
        if o.location_id != shift.location_id or not open_at(o, cut):
            continue
        paid = _paid_by(o, cut)
        # TODO: #1828 the total of the lines live at the cut, so a reprint reads as the first print.
        rows.append(
            OpenOrder(
                order_id=o.id, folio=o.folio, channel=o.channel, table_label=o.table_label,
                name=o.name, opened_at=o.opened_at, total=o.totals.total, paid=paid,
                due=max(0, o.totals.total - paid),
            )
        )  # fmt: skip
    return sorted(rows, key=lambda r: (instant_ms(r.opened_at), str(r.order_id)))


def kept_open_orders(rows: Sequence[OpenOrder]) -> list[OpenOrder]:
    """At most `SHIFT_REPORT_LIST_MAX` rows: the biggest `due` (the earlier of equal ones), still
    in their own order."""
    if len(rows) <= SHIFT_REPORT_LIST_MAX:
        return list(rows)
    ranked = sorted(range(len(rows)), key=lambda i: (-rows[i].due, i))
    keep = set(ranked[:SHIFT_REPORT_LIST_MAX])
    return [row for i, row in enumerate(rows) if i in keep]


def open_orders_due(rows: Iterable[OpenOrder]) -> int:
    """What every open order still owes, at most the money cap."""
    return min(MAX_CENTS, capped(row.due for row in rows))


def paid_on_open_orders(
    shift: Shift, orders: Iterable[Order], payments_of: dict[str, list[Payment]]
) -> int:
    """The payments in the shift's money (`payments_of`, by order id as text: the counted
    payments `paid_not_in_sales` sums, none in review) of the orders open at the cut."""
    cut = corte_cut(shift)
    return capped(
        pay.amount for o in orders if open_at(o, cut) for pay in payments_of.get(str(o.id), [])
    )
