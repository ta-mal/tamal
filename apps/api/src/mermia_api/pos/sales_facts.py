"""TM-291: what a stored POS order becomes in the sales facts the MermIA readers use
(`sale_ticket`, `sale_line`, `payment`; docs/tamal/02-data-model.md section 3.3, "From live
orders to facts"). Pure: the facts are a function of the order alone, so whatever the order in
which devices pushed it, the same merged order gives the same facts.

- A closed order is a `paid` ticket, a cancelled one a `cancelled` ticket. An open order (also a
  reopened one) and an empty order merged into another have no facts.
- The ticket's business date is the order's (`app.pos_project_order` reads it from the stored
  order): fixed when the order was first stored, from its opening and the 05:00 cutoff.
- Amounts come from the one totals engine (`tamal_contracts.money`). The discount is on the lines
  (their own and their share of the order's), never also on the ticket: the readers add ticket
  and line discounts together.
- A superseded line is no fact (an edit before sending). A voided line is a fact with `is_void`,
  worth its gross less its own discount: what was voided, as the SR rows carry it. The readers
  never count a void line as a sale.
- A reversed payment is no payment.
- A cancelled ticket is worth what was cancelled: the sum of its lines as projected.
"""

import datetime as dt
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from tamal_contracts.money import compute_order, discount_amount, line_gross, tax_included
from tamal_contracts.pos import FiscalStatus, Order, OrderLine, OrderStatus

_FISCAL_RANK = {  # it only moves forward, in this order (as tamal_pos_core.merge ranks it)
    FiscalStatus.none: 0,
    FiscalStatus.requested: 1,
    FiscalStatus.in_global: 2,
    FiscalStatus.stamped: 3,
}


@dataclass(frozen=True, slots=True)
class LineFact:
    id: UUID
    menu_item_id: UUID
    qty: Decimal
    unit_price: int
    discount: int
    tax: int
    net: int
    is_void: bool
    void_reason: str | None
    voided_by: UUID | None


@dataclass(frozen=True, slots=True)
class PaymentFact:
    id: UUID
    method: str
    amount: int
    tip: int
    provider_ref: str | None


@dataclass(frozen=True, slots=True)
class TicketFacts:
    status: Literal["paid", "cancelled"]
    opened_at: dt.datetime
    closed_at: dt.datetime | None
    channel: str
    table_label: str | None
    guests: int | None
    staff_id: UUID
    subtotal: int
    discount: int
    tax: int
    tip: int
    total: int
    fiscal_status: str
    lines: tuple[LineFact, ...]
    payments: tuple[PaymentFact, ...]

    def as_json(self) -> dict[str, Any]:
        """What `app.pos_project_order` reads: ids and instants as text, decimals as text."""
        return {
            "status": self.status,
            "opened_at": self.opened_at.isoformat(),
            "closed_at": self.closed_at.isoformat() if self.closed_at else None,
            "channel": self.channel,
            "table_label": self.table_label,
            "guests": self.guests,
            "staff_id": str(self.staff_id),
            "subtotal": self.subtotal,
            "discount": self.discount,
            "tax": self.tax,
            "tip": self.tip,
            "total": self.total,
            "fiscal_status": self.fiscal_status,
            "lines": [
                {
                    "id": str(x.id),
                    "menu_item_id": str(x.menu_item_id),
                    "qty": str(x.qty),
                    "unit_price": x.unit_price,
                    "discount": x.discount,
                    "tax": x.tax,
                    "net": x.net,
                    "is_void": x.is_void,
                    "void_reason": x.void_reason,
                    "voided_by": str(x.voided_by) if x.voided_by else None,
                }
                for x in self.lines
            ],
            "payments": [
                {
                    "id": str(x.id),
                    "method": x.method,
                    "amount": x.amount,
                    "tip": x.tip,
                    "provider_ref": x.provider_ref,
                }
                for x in self.payments
            ],
        }


def _line_fact(line: OrderLine) -> LineFact:
    if line.void is None:
        discount, net, tax = line.amounts.discount, line.amounts.net, line.amounts.tax
    else:  # what was voided: the order's share of a discount no longer applies to it
        gross = line_gross(line)
        discount = discount_amount(gross, line.discount)
        net = gross - discount
        tax = tax_included(net, line.tax_rate)
    return LineFact(
        id=line.id,
        menu_item_id=line.menu_item_id,
        qty=line.qty,
        # TODO: #310 the device's price is never checked against the menu price, so a waiter
        # without pos.discount can ring any price and it lands here unflagged.
        unit_price=line.price,
        discount=discount,
        tax=tax,
        net=net,
        is_void=line.void is not None,
        void_reason=line.void.reason_code if line.void else None,
        voided_by=line.void.by if line.void else None,
    )


def _has_live_parts(order: Order) -> bool:
    """A line neither voided nor superseded, or a payment not reversed (as app.pos_sales_hold
    reads the stored order)."""
    return any(x.void is None and x.superseded_by is None for x in order.lines) or any(
        x.reversal is None for x in order.payments
    )


def project(order: Order) -> TicketFacts | None:
    """The facts of an order, or None when it has none: open, or merged into another and empty
    (no live line, no live payment). A merged-away order that still has either is projected by
    its status, so a payment taken on it is never lost: the database holds those facts until a
    person clears them (TM-291 rounds 4 and 5, `held: merged_into`)."""
    if order.status is OrderStatus.open:
        return None
    computed = compute_order(order)  # the server's amounts, whatever the document carried
    if order.merged_into_order_id is not None and not _has_live_parts(computed):
        return None
    lines = tuple(
        _line_fact(x) for x in sorted(computed.lines, key=lambda x: x.id) if x.superseded_by is None
    )
    payments = tuple(
        PaymentFact(
            id=x.id, method=x.method.value, amount=x.amount, tip=x.tip, provider_ref=x.reference
        )
        for x in sorted(computed.payments, key=lambda x: x.id)
        if x.reversal is None
    )
    totals = computed.totals
    if order.status is OrderStatus.closed:
        status: Literal["paid", "cancelled"] = "paid"
        closed_at, total, tax = order.closed_at, totals.total, totals.tax
    else:
        status = "cancelled"
        closed_at = order.cancelled_at
        total, tax = sum(x.net for x in lines), sum(x.tax for x in lines)
    fiscal = max((c.fiscal_status for c in order.checks), key=_FISCAL_RANK.__getitem__)
    return TicketFacts(
        status=status,
        opened_at=order.opened_at,
        closed_at=closed_at,
        channel=order.channel.value,
        table_label=order.table_label,
        guests=order.guests,
        staff_id=order.assigned_to,
        subtotal=total - tax,
        discount=0,
        tax=tax,
        tip=totals.tip,
        total=total,
        fiscal_status=fiscal.value,
        lines=lines,
        payments=payments,
    )
