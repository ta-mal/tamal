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
- A dish refund of a closed bill (#1687) is a ticket of its own with negative amounts, on the
  business date it was refunded (the database works it out from `at`), tied to the bill's
  (`sale_ticket.refund_of`), so the readers' sums are net of it and the bill's day never changes.
  Its money is what the corte counts (`standing_refunds`). A tip given back is no sale.
- A bill a guest left without paying (#1994, "Se fue sin pagar"; `tamal_pos_core.walkout`) is a
  `paid` ticket worth what its payments took (`sale_total`, `sale_tax`), so they add up to it.
  Its lines keep every dish (cooked: units unchanged, never a void) and share the walkout amount
  out of their money and IVA, in id order, so the dishes' sales add up to the ticket's too. The
  database needs nothing of its own for it.
"""

import datetime as dt
from collections.abc import Sequence
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.money import (
    compute_order,
    discount_amount,
    line_gross,
    round_half_up,
    tax_included,
)
from tamal_contracts.pos import FiscalStatus, Order, OrderLine, OrderStatus
from tamal_pos_core.dish_refund import Refund, standing_refunds
from tamal_pos_core.references import redact_note, redact_reference
from tamal_pos_core.voided_qty import voided_qty
from tamal_pos_core.walkout import sale_tax, sale_total, walkout_amount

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
class RefundLineFact:
    """A dish given back; its quantity and amounts are negative."""

    id: UUID
    menu_item_id: UUID
    qty: Decimal
    unit_price: int
    tax: int
    net: int


@dataclass(frozen=True, slots=True)
class RefundFact:
    """A dish refund; its amounts are negative. `id` is its event's."""

    id: UUID
    at: dt.datetime
    payment_id: UUID
    method: str
    tax: int
    total: int
    lines: tuple[RefundLineFact, ...]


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
    refunds: tuple[RefundFact, ...]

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
            "refunds": [
                {
                    "id": str(x.id),
                    "at": x.at.isoformat(),
                    "payment_id": str(x.payment_id),
                    "method": x.method,
                    "tax": x.tax,
                    "total": x.total,
                    "lines": [
                        {
                            "id": str(y.id),
                            "menu_item_id": str(y.menu_item_id),
                            "qty": str(y.qty),
                            "unit_price": y.unit_price,
                            "tax": y.tax,
                            "net": y.net,
                        }
                        for y in x.lines
                    ],
                }
                for x in self.refunds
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


# TODO: #2012: a dish refund on a walked-out bill comes off its paid part again; refuse or cap it.
def _refund_facts(order: Order) -> tuple[RefundFact, ...]:
    """The dish refunds of a closed bill the corte counts (one of a payment the bill does not have
    is paid from no drawer, `dish_refund.drawer_refunds`). One over the rule names no dish
    (`work_out` leaves them for a later refund): only its money counts. The parts of a whole
    bill's refund (#1851, one per payment) are one refund: its dishes go with the first."""
    lines = {str(x.id): x for x in order.lines}
    methods = {x.id: x.method.value for x in order.payments}
    given: dict[str, int] = {}  # what each line gave back so far, with its IVA
    groups: dict[UUID, list[Refund]] = {}
    for r in standing_refunds(order):
        if r.data.payment_id in methods:
            groups.setdefault(r.data.whole_bill_id or r.event.id, []).append(r)
    facts = []
    for parts in groups.values():
        # TODO: #1785 one over only because it names a freed unit (#1750) took its paid dishes
        # back (`dish_refund._paid_part`): take those off the product mix too.
        by_the_rule = not parts[0].over
        rows: dict[str, RefundLineFact] = {}
        for line_id, qty, share in parts[0].shares if by_the_rule else ():
            line, before = lines[line_id], given.get(line_id, 0)
            given[line_id] = before + share
            # the IVA of what is given back so far less what the earlier ones took, so a line
            # given back unit by unit gives back exactly its own IVA
            tax = tax_included(before + share, line.tax_rate) - tax_included(before, line.tax_rate)
            same = rows.get(line_id)  # a refund may name a line twice
            rows[line_id] = RefundLineFact(
                id=line.id,
                menu_item_id=line.menu_item_id,
                qty=(same.qty if same else Decimal(0)) - qty,
                unit_price=line.price,
                tax=(same.tax if same else 0) - tax,
                net=(same.net if same else 0) - share,
            )
        if by_the_rule:
            taxed, whole = -sum(x.tax for x in rows.values()), parts[0].computed
        else:  # no dish to take a rate from: the bill's own share of IVA
            taxed, whole = order.totals.tax, order.totals.total
            if not whole:  # every line voided (a merge moved them): as they were sold
                sold = [(line_gross(x), x.tax_rate) for x in order.lines]
                taxed = sum(tax_included(gross, rate) for gross, rate in sold)
                whole = sum(gross for gross, _ in sold)
        so_far = 0
        for n, r in enumerate(parts):
            before, so_far = so_far, so_far + r.data.amount
            facts.append(
                RefundFact(
                    id=r.event.id,
                    at=r.event.at,
                    payment_id=r.data.payment_id,
                    method=methods[r.data.payment_id],
                    tax=_part(taxed, before, whole) - _part(taxed, so_far, whole),
                    total=-r.data.amount,
                    lines=() if n else tuple(rows.values()),
                )
            )
    return tuple(facts)


def _part(tax: int, amount: int, whole: int) -> int:
    """The IVA in the first `amount` of a `whole` that holds `tax`."""
    return round_half_up(Decimal(tax * amount) / whole) if whole else 0


def _walked_out_lines(lines: tuple[LineFact, ...], net: int, tax: int) -> tuple[LineFact, ...]:
    """#1994: the lines of a bill a guest left, holding `net` and `tax` of their money (what was
    paid): the rest is taken off the live lines in proportion, each line's share the difference
    of two running shares (as `_part`), so the shares add up to the rest exactly. Units, unit
    price and discount stay: the dishes were cooked."""
    live = [x for x in lines if not x.is_void]
    whole_net, whole_tax = sum(x.net for x in live), sum(x.tax for x in live)
    off_net, off_tax = whole_net - net, whole_tax - tax
    out: dict[UUID, LineFact] = {}
    seen_net, seen_tax = 0, 0
    for x in live:
        before_net, before_tax = seen_net, seen_tax
        seen_net, seen_tax = seen_net + x.net, seen_tax + x.tax
        out[x.id] = replace(
            x,
            net=x.net
            - (_part(off_net, seen_net, whole_net) - _part(off_net, before_net, whole_net)),
            tax=x.tax
            - (_part(off_tax, seen_tax, whole_tax) - _part(off_tax, before_tax, whole_tax)),
        )
    return tuple(out.get(x.id, x) for x in lines)


def project(order: Order) -> TicketFacts | None:
    """The facts of an order, or None when it is open. A merged-away order is projected by its
    status like any other: one that still has a live line or payment, so a payment taken on it
    is never lost (the database holds those facts until a person clears them; TM-291 rounds 4
    and 5, `held: merged_into`); an empty one, so its voids are never lost (no live sale, so
    nothing counts twice with the order its lines went into; the database writes them only when
    the order was closed or cancelled before its merge, TM-333, by the order the server received
    the two in, TM-339)."""
    # TODO: #1940 no facts for a table released with nothing on it (`release.released_to_nothing`,
    # no ticket in the corte since #1922); needs `app.pos_sales_gaps` to skip it first (migration)
    if order.status is OrderStatus.open:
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
        if walkout_amount(computed) > 0:  # #1994: only what was paid is a sale
            total, tax = sale_total(computed), sale_tax(computed)
            lines = _walked_out_lines(lines, total, tax)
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
        refunds=_refund_facts(computed) if status == "paid" else (),
    )
