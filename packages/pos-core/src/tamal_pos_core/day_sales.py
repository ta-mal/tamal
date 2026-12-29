"""#1757 (proposed, recommended default "ventas-hoy"; waiter loop r36): the sales of business
days, by hour or by waiter, from the POS documents (`GET /v1/reports/sales` with `group_by`
`hour` or `staff`; a manager's "Ventas de hoy" on the tablet).

- **Which days**: an order's `business_date`, which the server sets from the location's time
  zone and `business_day_cutoff` (the corte's boundary): a bill closed at 1 a.m. is the evening
  before's. Never a device's clock.
- **A sale** is a closed bill that counts as a ticket (`shift_report.counts_as_ticket`): its
  `totals.total` (no tip), as the corte's `net_sales`; `tickets` counts them, `discounts` their
  discounts.
- **By hour**: each closed bill in the local hour of its `closed_at` (the location's time zone).
  `key` is that hour's local start, `2026-12-27T23:00`, so the rows sort in time across
  midnight; `label` is `23:00`. No `tips`.
- **By waiter**: the bill's total split by who held the table at each payment
  (`waiter_sales.sales_by_waiter`), each bill one ticket of who held it when it closed
  (`holder_at_close`), and the tip of each standing payment (no reversal, no `qr` in review) of
  the days' orders, closed or not, to who held the table when it was taken
  (`hand_overs.waiter_at`): what each waiter's own "Mi turno" says. `key` is the person's id,
  `label` their name (`?` for one `names` lacks). Biggest sale first, then name, then id.
- **The total**: every sale, the voids of the bills that ended (`kitchen_voids`), and every
  standing payment's tip. On a day one shift sold, its numbers are that corte's.
- **Walkouts** (#1994, proposed, "fuga-gerente"): a bill a guest left without paying is a sale
  only for what was paid (`walkout.sale_total`) in the total, each hour and each waiter's row;
  the total alone counts the walkouts apart (`walkouts_count`, `walkouts_amount`, "Se fueron sin
  pagar"). A row's are null.

- **By dish** (#1859, proposed, "mas-vendido"): each dish's units and money on the closed
  bills, voids, courtesies and refunded units out (`item_sales.by_item`); the total carries what
  the dish refunds gave back (`dish_refunds`), so the rows plus it make the total's net sales.

Rows carry no voids (`0`): they are counted on the total only. A waiter's row carries no
discounts either. Every sum is capped (`money_cap.capped`). Pure.
"""

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from uuid import UUID
from zoneinfo import ZoneInfo

from tamal_contracts.finance import SalesGroupBy, SalesRow
from tamal_contracts.pos import Order, OrderStatus, Payment
from tamal_pos_core.corte_voids import kitchen_voids
from tamal_pos_core.hand_overs import waiter_at
from tamal_pos_core.item_sales import by_item
from tamal_pos_core.money_cap import capped
from tamal_pos_core.shift_report import _in_review_ids, counts_as_ticket
from tamal_pos_core.waiter_sales import holder_at_close, sales_by_waiter
from tamal_pos_core.walkout import sale_total, walkout_amount

UNKNOWN_NAME = "?"
"""The `label` of a person `names` does not have."""

GROUPS = frozenset({SalesGroupBy.hour, SalesGroupBy.staff, SalesGroupBy.item})
"""The groupings worked out from the POS documents (`item` since #1859: `item_sales`)."""


def _row(key: str, label: str, *, net: int, tickets: int, discounts: int = 0,
         tips: int | None = None) -> SalesRow:  # fmt: skip
    return SalesRow(
        key=key,
        label=label,
        tickets=tickets,
        net_sales=net,
        discounts=discounts,
        voids_count=0,
        voids_amount=0,
        tips=tips,
    )


def _hour(order: Order, zone: ZoneInfo) -> str:
    assert order.closed_at is not None  # a closed order has its instant (contract)
    return order.closed_at.astimezone(zone).strftime("%Y-%m-%dT%H:00")


def _standing(orders: Iterable[Order]) -> list[tuple[Order, Payment]]:
    """Each payment with no reversal and not in review (#950), with its order."""
    listed = list(orders)
    review = _in_review_ids(listed)
    return [
        (o, pay)
        for o in listed
        for pay in o.payments
        if pay.reversal is None and pay.id not in review
    ]


def day_sales(
    orders: Iterable[Order],
    *,
    group_by: SalesGroupBy,
    start: dt.date,
    end: dt.date,
    timezone: str,
    names: Mapping[UUID, str] | None = None,
    voids_only: Collection[UUID] = (),
) -> tuple[list[SalesRow], SalesRow]:
    """The rows and the total of the orders of business dates `start` to `end` among `orders`
    (one location's; see the module). `voids_only` as `shift_report`'s. Only `hour`, `staff`
    and `item` (`GROUPS`); any other is a `ValueError`."""
    if group_by not in GROUPS:
        raise ValueError(f"day_sales groups by hour, staff or item, not {group_by.value}")
    ours = [o for o in orders if start <= o.business_date <= end]
    closed = [
        o
        for o in ours
        if o.status is OrderStatus.closed and counts_as_ticket(o, voids_only=voids_only)
    ]
    standing = _standing(ours)
    ended = [o for o in ours if o.status is not OrderStatus.open]
    voids_count, voids_amount = kitchen_voids(ended, ended)
    walked = [amount for o in closed if (amount := walkout_amount(o)) > 0]
    total = SalesRow(
        key="total",
        label="Total",
        tickets=len(closed),
        net_sales=capped(sale_total(o) for o in closed),
        discounts=capped(o.totals.discount for o in closed),
        voids_count=voids_count,
        voids_amount=capped([voids_amount]),
        tips=capped(pay.tip for _, pay in standing),
        walkouts_count=len(walked),
        walkouts_amount=capped(walked),
    )
    if group_by is SalesGroupBy.hour:
        return _by_hour(closed, ZoneInfo(timezone)), total
    if group_by is SalesGroupBy.item:
        rows, refunded = by_item(closed)
        return rows, total.model_copy(update={"dish_refunds": refunded})
    return _by_staff(closed, standing, names or {}), total


def _by_hour(closed: list[Order], zone: ZoneInfo) -> list[SalesRow]:
    hours: dict[str, list[Order]] = {}
    for o in closed:
        hours.setdefault(_hour(o, zone), []).append(o)
    return [
        _row(
            key,
            key[-5:],
            net=capped(sale_total(o) for o in bills),
            tickets=len(bills),
            discounts=capped(o.totals.discount for o in bills),
        )
        for key, bills in sorted(hours.items())
    ]


def _by_staff(
    closed: list[Order], standing: list[tuple[Order, Payment]], names: Mapping[UUID, str]
) -> list[SalesRow]:
    sold: dict[UUID, int] = {}
    bills: dict[UUID, int] = {}
    tips: dict[UUID, int] = {}
    for o in closed:
        for who, amount in sales_by_waiter(o).items():
            sold[who] = sold.get(who, 0) + amount
        holder = holder_at_close(o)
        if holder is not None:
            bills[holder] = bills.get(holder, 0) + 1
    for o, pay in standing:
        taker = waiter_at(o, pay.created_at)
        if taker is not None and pay.tip > 0:
            tips[taker] = tips.get(taker, 0) + pay.tip
    people = set(sold) | set(bills) | set(tips)
    rows = [
        _row(
            str(who),
            names.get(who, UNKNOWN_NAME),
            net=capped([sold.get(who, 0)]),
            tickets=bills.get(who, 0),
            tips=capped([tips.get(who, 0)]),
        )
        for who in people
    ]
    return sorted(rows, key=lambda r: (-r.net_sales, r.label, r.key))
