"""#1757 (proposed, recommended default "ventas-hoy"; waiter loop r36): the sales of business
days, by day, hour, waiter, dish or payment method, from the POS documents
(`GET /v1/reports/sales`).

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
  `label` their name (`?` for one `names` lacks). Biggest sale less its refunds first, then
  name, then id.
- **The total**: every sale, the voids of the bills that ended (`kitchen_voids`), and every
  standing payment's tip. On a day one shift sold, its numbers are that corte's (since TM-2030
  its `tips` are the corte's `tips - dish_refund_tips`, see below).
- **Walkouts** (#1994, proposed, "fuga-gerente"): a bill a guest left without paying is a sale
  only for what was paid (`walkout.sale_total`) in the total and every row (hour, waiter,
  payment method, dish, day); the total alone counts the walkouts apart (`walkouts_count`,
  `walkouts_amount`, "Se fueron sin pagar"). A row's are null, but a day's, which is that day's
  total (TM-2238), carries that day's. A bill with a `walked_out` event
  is never in `Summed` (apps/api, v1/sales_report.py `_BY_DAY` reads it as a document).

- **Dish refunds** (TM-2030, TM-2237): for `hour`, `staff`, `payment_method` and `item` with
  `item_refunds_by_date=True`, the total and each row keep the sale in `net_sales` and say in
  `dish_refunds` what dish refunds gave back, so `net_sales - dish_refunds` is the corte's
  "Venta neta (con IVA)" and the screen's "Vendido", and the rows add up to the total's. A refund
  is one the corte counts (`dish_refund.standing_refunds`, over the rule or not, whose payment is
  on its bill; `dish_refund.drawer_refunds`), at its `amount` (a tip given back is no sale; a
  courtesy's units and a discount's share are already out of the amount). It falls on the
  business date of its own `at` (the location's time zone and cutoff), never before its bill's
  (the back office's rule, #1687), and only for a bill of a business date up to
  `REFUND_REACH_DAYS` before it (as the corte reads them): so a dish refunded today of
  yesterday's bill comes off today. By hour: the local hour of its `at` (a row with no bill may
  hold only a refund). By waiter: who held the table when the payment it gives back was taken
  (`waiter_at` its `created_at`, whom `sales_by_waiter` credits that payment's sale), else who
  held the bill when it closed. The tip a refund gave back (its `tip`, the corte's
  `dish_refund_tips`) comes off the day's `tips`, and the same waiter's, on the refund's day,
  never below 0: so when a tip given back today of an earlier bill is more than that waiter's
  tips today, the waiters' tips add up to more than the day's. The same floor applies
  per payment method.

- **By payment method** (TM-2237): split closed bills over standing payment amounts, with
  any balance under "Sin cobro". A bill counts once in each method a standing payment names,
  even when a late discount leaves that payment no sale, and once in the total. "Sin cobro"
  also counts a $0 bill (a courtesy) that no standing payment names: one ticket, no money.
  Each refund comes off its payment's method.
- **By dish**: by default the tablet ranking (#1859) already excludes refunded units and
  money from each row. Only its total carries `dish_refunds`. The office opts into dated
  refunds. Other groupings ignore `item_refunds_by_date`.

- **By day** (TM-2238): one row for each business date from `start` to `end`, days with nothing
  too, `key` and `label` the date: the total the report of that day alone answers (refunds on the
  day they were made, tips less the ones given back that day), without its voids. The total is the
  range's, as every other grouping's. A day's plain bills may come added up (`Summed`), so a
  server never reads a year of documents: the bills given as documents must not be in it.

Rows carry no voids (`0`): they are counted on the total only. A waiter's row carries no
discounts either. Every sum is capped (`money_cap.capped`). Pure.
"""

import datetime as dt
from collections import Counter
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from uuid import UUID
from zoneinfo import ZoneInfo

from tamal_contracts.finance import SalesGroupBy, SalesRow
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import Order, OrderEventKind, OrderStatus, Payment, PaymentMethod
from tamal_pos_core.context import business_date
from tamal_pos_core.corte_voids import kitchen_voids
from tamal_pos_core.dish_refund import REFUND_REACH_DAYS, DayRefund, standing_refunds
from tamal_pos_core.hand_overs import waiter_at
from tamal_pos_core.item_sales import items_by_refund_date, tablet_items
from tamal_pos_core.money_cap import capped
from tamal_pos_core.shift_report import _in_review_ids, counts_as_ticket
from tamal_pos_core.waiter_sales import holder_at_close, sales_by_waiter
from tamal_pos_core.walkout import sale_total, walkout_amount

UNKNOWN_NAME = "?"
"""The `label` of a person `names` does not have."""

GROUPS = frozenset(
    {
        SalesGroupBy.day,
        SalesGroupBy.hour,
        SalesGroupBy.staff,
        SalesGroupBy.item,
        SalesGroupBy.payment_method,
    }
)
"""The groupings worked out from the POS documents (`item` since #1859: `item_sales`)."""


MAX_DAYS_BY_DAY = 366
"""The most business days one request by `day` asks for (TM-2238); the other groupings read a
whole document per bill, and ask for up to 7."""


@dataclass(frozen=True, slots=True)
class Summed:
    """One business day's plain bills, added up where they are stored: tickets, their totals and
    discounts, the tips of the standing payments and the voids of the ended bills."""

    tickets: int = 0
    net_sales: int = 0
    discounts: int = 0
    tips: int = 0
    voids_count: int = 0
    voids_amount: int = 0


def _row(key: str, label: str, *, net: int, tickets: int, discounts: int = 0,
         tips: int | None = None, refunds: int = 0) -> SalesRow:  # fmt: skip
    return SalesRow(
        key=key,
        label=label,
        tickets=tickets,
        net_sales=net,
        discounts=discounts,
        voids_count=0,
        voids_amount=0,
        tips=tips,
        dish_refunds=refunds,
    )


def _local_hour(instant: dt.datetime, zone: ZoneInfo) -> str:
    return instant.astimezone(zone).strftime("%Y-%m-%dT%H:00")


def _hour(order: Order, zone: ZoneInfo) -> str:
    assert order.closed_at is not None  # a closed order has its instant (contract)
    return _local_hour(order.closed_at, zone)


# `_BY_DAY` (apps/api, v1/sales_report.py) repeats this rule in SQL: change both.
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


# `_BY_DAY` (apps/api, v1/sales_report.py) repeats this rule in SQL: change both.
def day_refunds(
    orders: Iterable[Order],
    *,
    start: dt.date,
    end: dt.date,
    timezone: str,
    cutoff: dt.time,
) -> list[DayRefund]:
    """The dish refunds among `orders` (one location's, of any business date) that fall on
    business dates `start` to `end` (see the module)."""
    zone = ZoneInfo(timezone)
    reach = start - dt.timedelta(days=REFUND_REACH_DAYS)
    out: list[DayRefund] = []
    for o in orders:
        # review round 2: the rule is worked out only for a bill that may have one on these days
        if not reach <= o.business_date <= end or not any(
            e.kind is OrderEventKind.dish_refunded for e in o.events
        ):
            continue
        payments = {pay.id: pay for pay in o.payments}
        for r in standing_refunds(o):
            pay = payments.get(r.data.payment_id)
            if pay is None:  # paid from no drawer: no corte counts it
                continue
            day = max(o.business_date, business_date(r.event.at, timezone, cutoff))
            if not start <= day <= end or (day - o.business_date).days > REFUND_REACH_DAYS:
                continue
            who = waiter_at(o, pay.created_at) or holder_at_close(o)
            out.append(
                DayRefund(
                    amount=r.data.amount,
                    tip=r.data.tip,
                    hour=_local_hour(r.event.at, zone),
                    waiter=who,
                    method=pay.method,
                    order=o,
                    refund=r,
                    day=day,
                )
            )
    return out


def day_sales(
    orders: Iterable[Order],
    *,
    group_by: SalesGroupBy,
    start: dt.date,
    end: dt.date,
    timezone: str,
    names: Mapping[UUID, str] | None = None,
    voids_only: Collection[UUID] = (),
    cutoff: dt.time = dt.time(0),
    item_refunds_by_date: bool = False,
    summed: Mapping[dt.date, Summed] | None = None,
) -> tuple[list[SalesRow], SalesRow]:
    """The rows and the total of the orders of business dates `start` to `end` among `orders`
    (one location's; see the module). `voids_only` as `shift_report`'s. `orders` may hold
    bills of earlier dates: only their dish refunds that fall on these dates count, by the
    location's `business_day_cutoff` (`cutoff`). `summed` (by `day` only): see
    the module. Only groupings in `GROUPS` are supported;
    any other is a `ValueError`."""
    if group_by not in GROUPS:
        raise ValueError(f"unsupported day_sales grouping: {group_by.value}")
    listed = list(orders)
    summed = summed or {}
    ours = [o for o in listed if start <= o.business_date <= end]
    refunds = day_refunds(listed, start=start, end=end, timezone=timezone, cutoff=cutoff)
    closed, standing, total = _total(ours, refunds, voids_only, list(summed.values()))
    if group_by is SalesGroupBy.day:
        return _by_day(ours, refunds, voids_only, summed, start, end), total
    if group_by is SalesGroupBy.item and not item_refunds_by_date:
        rows, refunded = tablet_items(closed)
        return rows, total.model_copy(update={"dish_refunds": refunded})
    if group_by is SalesGroupBy.item:
        return items_by_refund_date(closed, refunds), total
    if group_by is SalesGroupBy.hour:
        return _by_hour(closed, refunds, ZoneInfo(timezone)), total
    if group_by is SalesGroupBy.payment_method:
        return _by_method(closed, standing, refunds), total
    return _by_staff(closed, standing, refunds, names or {}), total


def _total(
    ours: list[Order],
    refunds: list[DayRefund],
    voids_only: Collection[UUID],
    summed: Sequence[Summed],
) -> tuple[list[Order], list[tuple[Order, Payment]], SalesRow]:
    """The closed bills that count and the standing payments of `ours`, and the total of them,
    of `summed` and of `refunds`."""
    closed = [
        o
        for o in ours
        if o.status is OrderStatus.closed and counts_as_ticket(o, voids_only=voids_only)
    ]
    standing = _standing(ours)
    ended = [o for o in ours if o.status is not OrderStatus.open]
    voids_count, voids_amount = kitchen_voids(ended, ended)
    tips = capped([*(pay.tip for _, pay in standing), *(s.tips for s in summed)])
    walked = [amount for o in closed if (amount := walkout_amount(o)) > 0]
    total = SalesRow(
        key="total",
        label="Total",
        tickets=len(closed) + sum(s.tickets for s in summed),
        net_sales=capped([*(sale_total(o) for o in closed), *(s.net_sales for s in summed)]),
        discounts=capped([*(o.totals.discount for o in closed), *(s.discounts for s in summed)]),
        voids_count=voids_count + sum(s.voids_count for s in summed),
        voids_amount=capped([voids_amount, *(s.voids_amount for s in summed)]),
        # TM-2030: less the tips the days' refunds gave back (the corte's `dish_refund_tips`)
        tips=max(0, tips - capped(r.tip for r in refunds)),
        dish_refunds=capped(r.amount for r in refunds),
        walkouts_count=len(walked),
        walkouts_amount=capped(walked),
    )
    return closed, standing, total


def _by_day(
    ours: list[Order],
    refunds: list[DayRefund],
    voids_only: Collection[UUID],
    summed: Mapping[dt.date, Summed],
    start: dt.date,
    end: dt.date,
) -> list[SalesRow]:
    bills: dict[dt.date, list[Order]] = {}
    back: dict[dt.date, list[DayRefund]] = {}
    for o in ours:
        bills.setdefault(o.business_date, []).append(o)
    for r in refunds:
        back.setdefault(r.day, []).append(r)
    rows = []
    for n in range((end - start).days + 1):
        day = start + dt.timedelta(days=n)
        plain = [summed[day]] if day in summed else []
        _, _, total = _total(bills.get(day, []), back.get(day, []), voids_only, plain)
        rows.append(
            total.model_copy(
                update={"key": str(day), "label": str(day), "voids_count": 0, "voids_amount": 0}
            )
        )
    return rows


def _by_hour(closed: list[Order], refunds: list[DayRefund], zone: ZoneInfo) -> list[SalesRow]:
    hours: dict[str, list[Order]] = {}
    back: dict[str, int] = {}
    for o in closed:
        hours.setdefault(_hour(o, zone), []).append(o)
    for r in refunds:
        hours.setdefault(r.hour, [])
        back[r.hour] = back.get(r.hour, 0) + r.amount
    return [
        _row(
            key,
            key[-5:],
            net=capped(sale_total(o) for o in bills),
            tickets=len(bills),
            discounts=capped(o.totals.discount for o in bills),
            refunds=capped([back.get(key, 0)]),
        )
        for key, bills in sorted(hours.items())
    ]


def _by_staff(
    closed: list[Order],
    standing: list[tuple[Order, Payment]],
    refunds: list[DayRefund],
    names: Mapping[UUID, str],
) -> list[SalesRow]:
    sold: dict[UUID, int] = {}
    bills: dict[UUID, int] = {}
    tips: dict[UUID, int] = {}
    back: dict[UUID, int] = {}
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
    for r in refunds:
        if r.waiter is not None:
            back[r.waiter] = back.get(r.waiter, 0) + r.amount
            tips[r.waiter] = tips.get(r.waiter, 0) - r.tip
    people = set(sold) | set(bills) | set(tips) | set(back)
    rows = [
        _row(
            str(who),
            names.get(who, UNKNOWN_NAME),
            net=capped([sold.get(who, 0)]),
            tickets=bills.get(who, 0),
            tips=capped([max(0, tips.get(who, 0))]),
            refunds=capped([back.get(who, 0)]),
        )
        for who in people
    ]
    # what is left of each one's sale first (TM-2030), then name, then id
    return sorted(rows, key=lambda r: (-(r.net_sales - (r.dish_refunds or 0)), r.label, r.key))


# The corte's labels (packages/tickets/src/strings.ts, paper.bill.method).
_METHODS: dict[str, str] = {
    PaymentMethod.cash: "Efectivo",
    PaymentMethod.card: "Tarjeta",
    PaymentMethod.transfer: "Transferencia",
    PaymentMethod.voucher: "Vales",
    PaymentMethod.other: "Otro",
    PaymentMethod.qr: "Pago con QR",
    "unpaid": "Sin cobro",
}


def _by_method(
    closed: list[Order], standing: list[tuple[Order, Payment]], refunds: list[DayRefund]
) -> list[SalesRow]:
    sold: Counter[str] = Counter()
    tips: Counter[str] = Counter()
    bills: Counter[str] = Counter()
    by_order: dict[UUID, list[Payment]] = {}
    for order, pay in standing:
        by_order.setdefault(order.id, []).append(pay)
        if pay.tip:
            tips[pay.method] += pay.tip
    for order in closed:
        # As in sales_by_waiter, a late discount can leave more paid than sold.
        # #1994: what a guest left without paying is no sale, so never "Sin cobro"
        left = sale_total(order)
        pays = by_order.get(order.id, [])
        used: set[str] = {pay.method for pay in pays}
        for pay in sorted(pays, key=lambda p: (instant_ms(p.created_at), p.id)):
            amount = min(left, pay.amount)
            sold[pay.method] += amount
            left -= amount
        if left or not used:
            sold["unpaid"] += left
            used.add("unpaid")
        bills.update(used)
    back: Counter[str] = Counter()
    for r in refunds:
        back[r.method] += r.amount
        tips[r.method] -= r.tip
    return [
        _row(
            method,
            label,
            net=capped([sold[method]]),
            tickets=bills[method],
            tips=capped([max(0, tips[method])]),
            refunds=capped([back[method]]),
        )
        for method, label in _METHODS.items()
        if method in bills or method in tips or method in back
    ]
