"""The shift report ('corte de caja') from the documents (contract 03 section 4 rule 14, section
5.2 "What counts as a void", section 5.5; `tamal_contracts.pos.ShiftReport`).

The server answers it (`GET /v1/pos/shifts/{id}/report`, `GET /v1/shifts/{id}`) and a tablet
prints the same sum of its own documents. Every number is a sum of integer centavos the totals
engine already computed on the documents: nothing is divided or rounded here.

What it counts:

- **The shift's orders**: those of the shift's own location with a payment (live or reversed)
  that names the shift. A payment of another location's order that names it is in no number
  (#292): the cash went into another drawer.
- **Tickets** (`orders_closed`, `orders_cancelled`, `orders_reopened`): every such order but one
  merged into another with no line and no payment left (`counts_as_ticket`): it is kept only for
  its voids, as `sale_ticket.voids_only` is in the sales facts (#337).
- **Sales** (`net_sales`, `tax`, `discounts`, `courtesies`): the closed tickets' totals.
- **Money** (`tips`, `by_method`, `expected_cash`): the live payments that name the shift, and its
  cash movements (`expected_cash_of`).
- **Voids**: the lines voided after a station got them, of every order of the shift.

Held orders and orders before the location's Tamal start date are counted like any other: the
report is the drawer, and their cash is in it. The sales facts leave them out
(`docs/decisions/pos-sync.md`).
"""

from collections.abc import Iterable, Mapping
from uuid import UUID

from tamal_contracts.pos import (
    CashMovement,
    DiscountKind,
    MethodTotal,
    Order,
    OrderStatus,
    PaymentMethod,
    Shift,
    ShiftReport,
)
from tamal_pos_core.shifts import (
    expected_cash_of,
    kitchen_voids,
    live_payments_of,
    standing_count,
    standing_float,
)

UNKNOWN_CASHIER = "?"
"""`cashier_name` of a person the server does not know (the mock prints the same)."""


def counts_as_ticket(order: Order) -> bool:
    """False for an order merged into another with no line that counts and no live payment: it
    stays only for its voids (#337). Any other order of a shift is a ticket."""
    if order.merged_into_order_id is None:
        return True
    lines = any(line.void is None and line.superseded_by is None for line in order.lines)
    paid = any(payment.reversal is None for payment in order.payments)
    return lines or paid


def shift_report(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    location_name: str,
    names: Mapping[UUID, str],
) -> ShiftReport:
    """The report of `shift`. `orders` and `cash_movements` may hold others: only the shift's own,
    of its own location, are counted. `names` gives each person's name as it is printed; a person
    it does not have is left out of `staff_names`."""
    # TODO: #358 an order paid across two shifts counts its whole sale in each shift's report.
    sold = [
        order
        for order in orders
        if order.location_id == shift.location_id
        and any(payment.shift_id == shift.id for payment in order.payments)
    ]
    tickets = [order for order in sold if counts_as_ticket(order)]
    closed = [order for order in tickets if order.status is OrderStatus.closed]
    payments = live_payments_of(shift, sold)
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
    expected = expected_cash_of(shift, sold, movements)
    counted = standing_count(shift)
    people = {shift.opened_by, *(m.created_by for m in movements)}
    people |= {m.authorized_by for m in movements if m.authorized_by is not None}
    if shift.close is not None:
        people.add(shift.close.by)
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
        counted_cash=counted,
        difference=None if counted is None else counted - expected,
    )
