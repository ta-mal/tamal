"""TM-291: what a stored POS order becomes in the sales facts the MermIA readers use
(`sale_ticket`, `sale_line`, `payment`; docs/tamal/02-data-model.md section 3.3, "From live
orders to facts"). Pure: the facts are a function of the order alone, so whatever the order in
which devices pushed it, the same merged order gives the same facts.

- A closed order is a `paid` ticket, a cancelled one a `cancelled` ticket, merged into another or
  not. An open order (also a reopened one) has no facts. Whether a merged-away order's facts are
  written is the database's call (`app.pos_sales_project`): held while it has a live line or
  payment, kept with its voids when it is empty and already had a ticket, none otherwise. Once
  a person clears a closed one that still has live lines and the clearance recorded where they
  went, the database leaves those lines out, so they count once, there (#318).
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
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.money import compute_order, discount_amount, line_gross, tax_included
from tamal_contracts.pos import FiscalStatus, Order, OrderLine, OrderStatus
from tamal_pos_core.references import redact_note, redact_reference
from tamal_pos_core.release import released_to_nothing
from tamal_pos_core.voided_qty import voided_qty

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


def _line_fact(line: OrderLine, lines: Sequence[OrderLine]) -> LineFact:
    qty = line.qty
    if line.void is None:
        discount, net, tax = line.amounts.discount, line.amounts.net, line.amounts.tax
    else:
        # what was voided: the units the void took (#1309; the units that stayed are the line
        # beside it, a sale of its own), and the order's share of a discount no longer applies
        qty = voided_qty(lines, line)
        counted = line if qty == line.qty else line.model_copy(update={"qty": qty})
        gross = line_gross(counted)
        discount = discount_amount(gross, line.discount, qty=counted.qty)  # #1744: some units
        net = gross - discount
        tax = tax_included(net, line.tax_rate)
    return LineFact(
        id=line.id,
        menu_item_id=line.menu_item_id,
        qty=qty,
        unit_price=line.price,  # off the menu price: `price_changed` held the order (#310)
        discount=discount,
        tax=tax,
        net=net,
        is_void=line.void is not None,
        void_reason=line.void.reason_code if line.void else None,
        voided_by=line.void.by if line.void else None,
    )


def project(order: Order) -> TicketFacts | None:
    """The facts of an order, or None when it is open. A merged-away order is projected by its
    status like any other: one that still has a live line or payment, so a payment taken on it
    is never lost (the database holds those facts until a person clears them; TM-291 rounds 4
    and 5, `held: merged_into`); an empty one, so its voids are never lost (no live sale, so
    nothing counts twice with the order its lines went into; the database writes them only when
    the order was closed or cancelled before its merge, TM-333, by the order the server received
    the two in, TM-339). A table released with nothing on it (#1922, proposed) has none either,
    as it is no ticket in the corte (contract 03 section 5.5 rule 1): None removes any it had."""
    if order.status is OrderStatus.open or released_to_nothing(order):
        return None
    computed = compute_order(order)  # the server's amounts, whatever the document carried
    lines = tuple(
        _line_fact(x, computed.lines)
        for x in sorted(computed.lines, key=lambda x: x.id)
        if x.superseded_by is None
    )
    payments = tuple(
        PaymentFact(
            id=x.id,
            method=x.method.value,
            amount=x.amount,
            tip=x.tip,
            # #912: a reference stored before the masking (#862) never reaches `payment` raw.
            provider_ref=None if x.reference is None else redact_reference(x.method, x.reference),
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
        # #979: stops at the cap like the paid totals (#975); the database bound still holds such
        # a ticket as `out_of_bounds`
        total = min(sum(x.net for x in lines), MAX_CENTS)
        tax = min(sum(x.tax for x in lines), MAX_CENTS)
    fiscal = max((c.fiscal_status for c in order.checks), key=_FISCAL_RANK.__getitem__)
    return TicketFacts(
        status=status,
        opened_at=order.opened_at,
        closed_at=closed_at,
        channel=order.channel.value,
        # #912: an order stored before the masking never reaches the ticket fact raw.
        table_label=None if order.table_label is None else redact_note(order.table_label),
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
