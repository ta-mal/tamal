"""The shift report ('corte de caja') from the documents (contract 03 section 4 rule 14, section
5.2 "What counts as a void", section 5.5; `tamal_contracts.pos.ShiftReport`).

The server answers it (`GET /v1/pos/shifts/{id}/report`, `GET /v1/shifts/{id}`) and a tablet
prints the same sum of its own documents. Every number is a sum of integer centavos the totals
engine already computed on the documents: nothing is divided or rounded here.

What it counts (since v0.9, #358; v0.10, #377 to #380):

- **Whose sale** (`sale_shift_id`): an order's sale counts in one shift only, decided when the
  order first ended: the shift of its closing payment then; an order with no payment of a
  shift of its location, the shift open where it ended. A later reopen, refund or payment never
  moves it, and an open order that never ended is in no shift's sale yet. Only orders of the
  shift's own location count: a payment of another location's order that names the shift is
  in no number (#292).
- **Tickets** (`orders_closed`, `orders_cancelled`, `orders_reopened`): every order whose sale
  is the shift's but one merged into another with no line and no payment left
  (`counts_as_ticket`): it is kept only for its voids, as `sale_ticket.voids_only` is in the
  sales facts (#337).
- **Sales** (`net_sales`, `tax`, `discounts`, `courtesies`): those closed tickets' totals.
- **Voids**: the lines voided after a station got them, of every order whose sale is the shift's.
- **Money** (`tips`, `by_method`, `expected_cash`): the counted payments in the shift's drawer
  (`shifts.drawer_of`, `shifts.counted`), of the location's orders, whatever shift their sale
  is in, and its cash movements (`expected_cash_of`). A payment taken after its shift's close
  is in the drawer of the shift opened next on that register and open then, else still the
  closed shift's (review R2-M1 of #377); the next shift lists it in `paid_into_closed`.
  `paid_not_in_sales` and `sales_paid_elsewhere` say how far the money and the sales differ.
- **Strays** (`stray_payments`): the live payments of the location's orders of the shift's
  business date that name no shift the caller knows of the location (#292). In no number.
- **After the close** (`after_close`): what changed since the cashier counted (#377).
- **Long lists** (since v0.12, #384): `stray_payments`, `after_close` and `paid_into_closed`
  keep at most `SHIFT_REPORT_LIST_MAX` rows each (`_kept`: in `after_close` the rows that
  touch the counted cash first, the kinds taking turns, biggest first; in the others the
  biggest amounts), still in their own order;
  `*_omitted` counts the rest. The numbers above count every payment, listed or not.

Held orders and orders before the location's Tamal start date are counted like any other: the
report is the drawer, and their cash is in it. The sales facts leave them out
(`docs/decisions/pos-sync.md`).
"""

import datetime as dt
from collections.abc import Iterable, Mapping, Sequence
from typing import Any
from uuid import UUID

from tamal_contracts.pos import (
    SHIFT_REPORT_LIST_MAX,
    AfterClose,
    AfterCloseKind,
    CashMovement,
    DiscountKind,
    MethodTotal,
    Order,
    OrderEventKind,
    OrderStatus,
    Payment,
    PaymentMethod,
    Shift,
    ShiftReport,
    StrayPayment,
)
from tamal_pos_core.shifts import (
    counted,
    counted_payments_of,
    drawer_of,
    expected_cash_of,
    kitchen_voids,
    standing_count,
    standing_float,
)

UNKNOWN_CASHIER = "?"
"""`cashier_name` of a person the server does not know (the mock prints the same)."""

NO_PAYMENT_DAYS = dt.timedelta(days=1)
"""An order with no payment of a shift of its location is a shift's only when their business
dates are at most this far apart, on either side (contract 03 section 5.5, #378): a shift left
open for days takes none of today's orders, and what the server reads for a report is bounded."""

_ENDS = (OrderEventKind.closed, OrderEventKind.cancelled)


def counts_as_ticket(order: Order) -> bool:
    """False for an order merged into another with no line that counts and no live payment: it
    stays only for its voids (#337). Any other order of a shift is a ticket."""
    if order.merged_into_order_id is None:
        return True
    lines = any(line.void is None and line.superseded_by is None for line in order.lines)
    paid = any(payment.reversal is None for payment in order.payments)
    return lines or paid


def _first_end(order: Order) -> tuple[dt.datetime, UUID, OrderEventKind] | None:
    events = [e for e in order.events if e.kind in _ENDS]
    if events:
        first = min(events, key=lambda e: (e.at, e.id))
        return first.at, first.device_id, first.kind
    if order.status is OrderStatus.closed and order.closed_at is not None:
        return order.closed_at, order.device_id, OrderEventKind.closed
    if order.status is OrderStatus.cancelled and order.cancelled_at is not None:
        return order.cancelled_at, order.device_id, OrderEventKind.cancelled
    return None


def first_end(order: Order) -> tuple[dt.datetime, UUID] | None:
    """When the order first ended, and the device that ended it: its earliest `closed` or
    `cancelled` event (then the lowest id); with none, `closed_at` or `cancelled_at` and the
    order's own device. None: it never ended (an open order that was never closed)."""
    ended = _first_end(order)
    return None if ended is None else (ended[0], ended[1])


def _closing_payment(order: Order, payments: list[Payment], instant: dt.datetime) -> Payment | None:
    """The closing payment when the order first ended at `instant`: of the payments taken by
    then, the latest one not reversed by then, else the latest; by `created_at`, then the
    highest id. With none taken by then, a payment stamped later closed it only when no
    reopen came between (a device clock behind): of those before the first reopen after
    `instant` (all of them, with no reopen). None: the order first ended with no payment
    (review M1 of #377: a later payment after a reopen never moves the sale)."""
    taken = [pay for pay in payments if pay.created_at <= instant]
    if not taken:
        reopens = [e.at for e in order.events if e.kind is OrderEventKind.reopened]
        until = min((t for t in reopens if t > instant), default=instant) if reopens else None
        taken = [pay for pay in payments if until is None or pay.created_at < until]
    if not taken:
        return None
    live = [pay for pay in taken if pay.reversal is None or pay.reversal.at > instant]
    return max(live or taken, key=lambda pay: (pay.created_at, pay.id))


def sale_shift_id(order: Order, shifts: Iterable[Shift]) -> UUID | None:
    """The shift an order's sale counts in (contract 03 section 5.5, since v0.10), decided when
    the order first ended (`first_end`), so a later reopen, refund or payment never moves it:

    1. the shift of its closing payment then (`_closing_payment`), among its payments that
       name a shift of its location in `shifts`; a stray payment is never the closing one
       (#379);
    2. with no closing payment, the shift of its location (among `shifts`) open at that instant,
       of a business date at most a day from the order's on either side (#378): the one opened
       on the device that ended it, else one of the order's own business date, else the one
       opened first (then the lowest id).

    None: an order that never ended (#377), or no such shift."""
    shifts = [s for s in shifts if s.location_id == order.location_id]
    ended = first_end(order)
    if ended is None:
        return None
    instant, device = ended
    known = {s.id for s in shifts}
    paid = [pay for pay in order.payments if pay.shift_id in known]
    closing = _closing_payment(order, paid, instant)
    if closing is not None:
        return closing.shift_id
    open_then = [
        s
        for s in shifts
        if abs(s.business_date - order.business_date) <= NO_PAYMENT_DAYS
        and s.opened_at <= instant
        and (s.close is None or instant <= s.close.at)
    ]
    if not open_then:
        return None
    return min(
        open_then,
        key=lambda s: (
            s.device_id != device,
            s.business_date != order.business_date,
            s.opened_at,
            s.id,
        ),
    ).id


def _strays(shift: Shift, orders: Iterable[Order], known: set[UUID]) -> list[StrayPayment]:
    found = [
        (pay, order)
        for order in orders
        if order.location_id == shift.location_id and order.business_date == shift.business_date
        for pay in order.payments
        if pay.reversal is None and pay.shift_id not in known
    ]
    found.sort(key=lambda found_one: (found_one[0].created_at, found_one[0].id))
    return [
        StrayPayment(
            order_id=order.id, folio=order.folio, payment_id=pay.id, method=pay.method,
            amount=pay.amount, tip=pay.tip, shift_id=pay.shift_id,
        )
        for pay, order in found
    ]  # fmt: skip


def _paid(o: Order, pay: Payment, known: Mapping[UUID, Shift]) -> AfterClose:
    drawer = drawer_of(pay, known.values())
    return AfterClose(
        kind=AfterCloseKind.paid, at=pay.created_at, order_id=o.id, folio=o.folio,
        payment_id=pay.id, amount=pay.amount, shift_id=pay.shift_id,
        drawer_shift_id=drawer if drawer in known else None,
    )  # fmt: skip


def _paid_into_closed(
    shift: Shift, taken: list[Order], known: Mapping[UUID, Shift]
) -> list[AfterClose]:
    """The payments in the shift's money that name another shift: taken into an earlier shift
    of its register after that one's close (review R2-M1 of #377), by `at`."""
    found = [
        _paid(o, pay, known)
        for o in taken
        for pay in o.payments
        if pay.shift_id != shift.id and counted(shift, pay, known.values())
    ]
    return sorted(found, key=lambda c: (c.at, c.order_id, str(c.payment_id)))


def _after_close(
    shift: Shift, sold: list[Order], taken: list[Order], known: Mapping[UUID, Shift]
) -> list[AfterClose]:
    """What changed after the shift's close (#377), by `at`: of the orders whose sale is the
    shift's, a first close (#383), the reopens, cancels and kitchen voids, and the payments
    into any shift taken after it; the shift's own payments taken after it; and the payments
    in its drawer reversed after it. A `paid` row says whose money holds the payment
    (`drawer_of`). Nothing while the shift is open."""
    if shift.close is None:
        return []
    closed = shift.close.at
    kinds = {OrderEventKind.reopened: AfterCloseKind.reopened}
    kinds[OrderEventKind.cancelled] = AfterCloseKind.cancelled
    found = [
        AfterClose(kind=kinds[e.kind], at=e.at, order_id=o.id, folio=o.folio)
        for o in sold
        for e in o.events
        if e.kind in kinds and e.at > closed
    ]
    for o in sold:
        ended = _first_end(o)
        if ended is not None and ended[2] is OrderEventKind.closed and ended[0] > closed:
            found.append(
                AfterClose(kind=AfterCloseKind.closed, at=ended[0], order_id=o.id, folio=o.folio)
            )
    found += [
        AfterClose(
            kind=AfterCloseKind.voided, at=line.void.at, order_id=o.id, folio=o.folio,
            line_id=line.id, amount=line.amounts.gross,
        )
        for o in sold
        for line in o.lines
        if line.void is not None and line.sent_at is not None and line.void.at > closed
    ]  # fmt: skip
    mine = {o.id for o in sold}
    for o in {o.id: o for o in [*sold, *taken]}.values():
        for pay in o.payments:
            if pay.created_at > closed and (pay.shift_id == shift.id or o.id in mine):
                found.append(_paid(o, pay, known))
            if (
                pay.reversal is not None
                and pay.reversal.at > closed
                and drawer_of(pay, known.values()) == shift.id
            ):
                found.append(
                    AfterClose(
                        kind=AfterCloseKind.refunded, at=pay.reversal.at, order_id=o.id,
                        folio=o.folio, payment_id=pay.id, amount=pay.amount,
                    )
                )  # fmt: skip
    return sorted(found, key=lambda c: (c.at, c.order_id, c.kind, str(c.payment_id or c.line_id)))


def shift_report(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    location_name: str,
    names: Mapping[UUID, str],
    shifts: Iterable[Shift],
) -> ShiftReport:
    """The report of `shift`. `orders` and `cash_movements` may hold others: only what is the
    shift's, of its own location, is counted. `shifts` are the location's other shifts the
    caller holds: every one the payments of `orders` name (a payment into one it lacks reads as
    a stray, and is never an order's closing payment), and every one open while this one was
    (an order with no payment may be theirs). A tablet passes its open shifts and its
    snapshot's `payment_shifts` (#380). `names` gives each person's name as it is printed; a
    person it does not have is left out of `staff_names`."""
    known = {s.id: s for s in shifts if s.location_id == shift.location_id} | {shift.id: shift}
    ours = [order for order in orders if order.location_id == shift.location_id]
    taken = [
        o
        for o in ours
        if any(
            pay.shift_id == shift.id or drawer_of(pay, known.values()) == shift.id
            for pay in o.payments
        )
    ]
    sold = [o for o in ours if sale_shift_id(o, known.values()) == shift.id]
    tickets = [order for order in sold if counts_as_ticket(order)]
    closed = [order for order in tickets if order.status is OrderStatus.closed]
    in_sales = {order.id for order in closed}
    payments = counted_payments_of(shift, taken, shifts=known.values())
    movements = sorted(
        (m for m in cash_movements if m.shift_id == shift.id),
        key=lambda m: (m.created_at, m.id),
    )
    voids_count, voids_amount = kitchen_voids(sold)
    by_method = [
        MethodTotal(
            method=method,
            count=len(mine),
            amount=sum(pay.amount for pay in mine),
            tips=sum(pay.tip for pay in mine),
        )
        for method in PaymentMethod
        if (mine := [pay for pay in payments if pay.method is method])
    ]
    expected = expected_cash_of(shift, taken, movements, shifts=known.values())
    count = standing_count(shift)
    in_money = {pay.id for pay in payments}
    people = {shift.opened_by, *(m.created_by for m in movements)}
    people |= {m.authorized_by for m in movements if m.authorized_by is not None}
    if shift.close is not None:
        people.add(shift.close.by)
    strays = _strays(shift, ours, set(known))
    after = _after_close(shift, sold, taken, known)
    into_closed = _paid_into_closed(shift, taken, known)
    return ShiftReport(
        shift=shift,
        location_name=location_name,
        cashier_name=names.get(shift.opened_by, UNKNOWN_CASHIER),
        staff_names={who: names[who] for who in people if who in names},
        orders_closed=len(closed),
        orders_cancelled=sum(1 for o in tickets if o.status is OrderStatus.cancelled),
        orders_reopened=sum(1 for o in tickets if o.reopen_count > 0),
        net_sales=sum(o.totals.total for o in closed),
        tax=sum(o.totals.tax for o in closed),
        tips=sum(pay.tip for pay in payments),
        discounts=sum(o.totals.discount for o in closed),
        courtesies=sum(
            line.amounts.discount
            for o in closed
            for line in o.lines
            if line.void is None
            and line.superseded_by is None
            and line.discount is not None
            and line.discount.kind is DiscountKind.courtesy
        ),
        voids_count=voids_count,
        voids_amount=voids_amount,
        by_method=by_method,
        cash_movements=movements,
        opening_float=standing_float(shift),
        expected_cash=expected,
        counted_cash=count,
        difference=None if count is None else count - expected,
        paid_not_in_sales=sum(
            pay.amount
            for o in taken
            if o.id not in in_sales
            for pay in counted_payments_of(shift, [o], shifts=known.values())
        ),
        sales_paid_elsewhere=sum(
            pay.amount
            for o in closed
            for pay in o.payments
            if pay.reversal is None and pay.id not in in_money
        ),
        # TODO: #416 junk strays cost nothing, so they can push a real one out: page the rest
        stray_payments=_kept(strays, [-(s.amount + s.tip) for s in strays]),
        stray_payments_omitted=_omitted(strays),
        after_close=_kept(after, _turns(after, _counted_cash(after, taken, payments))),
        after_close_omitted=_omitted(after),
        paid_into_closed=_kept(into_closed, [-c.amount for c in into_closed]),
        paid_into_closed_omitted=_omitted(into_closed),
    )


_KIND_TURN = {
    kind: turn
    for turn, kind in enumerate(
        (
            AfterCloseKind.cancelled,
            AfterCloseKind.reopened,
            AfterCloseKind.voided,
            AfterCloseKind.refunded,
            AfterCloseKind.paid,
            AfterCloseKind.closed,
        )
    )
}


_ABOUT_AN_ORDER = frozenset(
    {AfterCloseKind.cancelled, AfterCloseKind.reopened, AfterCloseKind.voided}
)


def _counted_cash(
    rows: list[AfterClose], taken: list[Order], payments: list[Payment]
) -> list[int | None]:
    """How much of the cash this drawer counted each `after_close` row touches (#384, reviews
    rounds 2 and 3), or None: a refund of a cash payment in the drawer's money (its amount and
    tip), and a cancel, reopen or kitchen void of an order with such payments (their sum). A
    device can fake one only by adding that much cash to the expected cash, which the difference
    then shows; a card payment is not in the expected cash, so it never counts here. An order's
    cash goes only to its latest row of each kind (#418), since one order's many rows cost that
    cash once."""
    cash = {p.id: p.amount + p.tip for p in payments if p.method is PaymentMethod.cash}
    of_order = {o.id: sum(cash.get(p.id, 0) for p in o.payments) for o in taken}
    # #418: one order's many rows of a kind cost its cash once, so only its latest row of each
    # kind (by `at`, then list order) takes the order's cash; its older rows rank with the rest
    latest: dict[tuple[UUID, AfterCloseKind], int] = {}
    for i, c in enumerate(rows):
        if c.kind in _ABOUT_AN_ORDER:
            key = (c.order_id, c.kind)
            if key not in latest or rows[latest[key]].at <= c.at:
                latest[key] = i
    weights: list[int | None] = []
    for i, c in enumerate(rows):
        if c.kind is AfterCloseKind.refunded:
            weights.append(cash.get(c.payment_id) if c.payment_id is not None else None)
        elif (
            c.kind in _ABOUT_AN_ORDER
            and latest[(c.order_id, c.kind)] == i
            and of_order.get(c.order_id, 0) > 0
        ):
            weights.append(of_order[c.order_id])
        else:
            weights.append(None)
    return weights


def _turns(rows: list[AfterClose], cash: list[int | None]) -> list[tuple[bool, int, int]]:
    """Each `after_close` row's rank (#384): the rows that touch the counted cash (`cash` not
    None) before the rest; within each, the kinds take turns, the biggest row of each kind
    (cancelled, reopened, voided, refunded, paid, closed: by the counted cash it touches, else
    its `amount`), then the second biggest of each, and so on. A flood of one kind never pushes a
    row of another kind out, and hiding a row about the counted cash costs at least as much
    cash as that row touches."""

    def size(i: int) -> int:
        counted = cash[i]
        return rows[i].amount if counted is None else counted

    ranks: list[tuple[bool, int, int]] = [(False, 0, 0)] * len(rows)
    for first in (True, False):
        for kind, turn in _KIND_TURN.items():
            mine = [
                i for i, c in enumerate(rows) if c.kind is kind and (cash[i] is not None) is first
            ]
            for place, i in enumerate(sorted(mine, key=lambda i: (-size(i), i))):
                ranks[i] = (not first, place, turn)
    return ranks


def _kept[R: (StrayPayment, AfterClose)](rows: list[R], ranks: Sequence[Any]) -> list[R]:
    """At most `SHIFT_REPORT_LIST_MAX` of `rows` (#384): the smallest `ranks` (row i's is
    `ranks[i]`; the list's own order breaks a tie), listed in the list's own order. A device
    sets every row's time, so the cap never keeps by time alone."""
    if len(rows) <= SHIFT_REPORT_LIST_MAX:
        return rows
    order = sorted(range(len(rows)), key=lambda i: (ranks[i], i))
    return [rows[i] for i in sorted(order[:SHIFT_REPORT_LIST_MAX])]


def _omitted(rows: list[StrayPayment] | list[AfterClose]) -> int:
    """How many rows past `SHIFT_REPORT_LIST_MAX` a list leaves out (#384)."""
    return max(0, len(rows) - SHIFT_REPORT_LIST_MAX)
