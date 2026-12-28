"""#1851 (proposed, recommended default "devolver-toda", r57): "Devolver toda la cuenta".

A manager gives back a whole closed bill with one reason and one PIN. Underneath it is the dish
refund of #1679 (`dish_refund`): one `dish_refunded` per payment with money left, all with the
same `data.whole_bill_id`, the same dishes (every unit not yet given back) and the same `at`;
the rule reads them as one refund (`dish_refund.work_out`).

What it gives back (`plan`), read from the merged document only, so the server and every tablet
give the same answer:

- **Dishes**: every live line with units left that are worth something: a line sold by the unit
  its units not yet back (less the ones a courtesy freed, #1744, worth nothing), a line sold by
  weight (or a fractional quantity) whole if untouched. A line worth $0.00 (a courtesy on all of
  it) is left out. More than `DISH_REFUND_ITEMS_MAX` lines: no plan (one dish at a time).
- **Money**: the dishes' worth by the rule, shared over the payments in the order they were
  taken (`created_at`, then id): each takes what is left on it after its whole tip, up to what
  is still to place. Each payment's whole tip goes back too, unless it already went back. A
  payment with nothing to give back has no part. Dishes worth more than the payments have left
  (an earlier refund was over): no plan.

Pure: no clock, no database. The app's twin is `apps/app/src/local/wholeBill.ts`; both pass the
`whole_bills` cases of `packages/api-contracts/vectors/dish_refund.json`.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from decimal import Decimal

from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import DISH_REFUND_ITEMS_MAX, Order
from tamal_pos_core.dish_refund import (
    Asked,
    LineFact,
    PaymentFact,
    _asked,
    _facts,
    _work,
    refund_data,
    unit_share,
)


@dataclass(frozen=True)
class Part:
    """What one payment gives back: its part of the dishes' worth and its whole tip (or 0)."""

    payment_id: str
    amount: int
    tip: int


@dataclass(frozen=True)
class Plan:
    """A whole-bill refund: the dishes every part names, and each payment's part."""

    items: tuple[tuple[str, Decimal], ...]
    parts: tuple[Part, ...]

    @property
    def total(self) -> int:
        """What goes back in all, tips included."""
        return sum(p.amount + p.tip for p in self.parts)


def _whole(value: Decimal) -> bool:
    return value == value.to_integral_value()


def plan(
    lines: Mapping[str, LineFact], payments: Mapping[str, PaymentFact], asked: Iterable[Asked]
) -> Plan | None:
    """The whole-bill refund of the lines (in their order) and payments (in the order they were
    taken) after the refunds `asked`, or None when there is nothing to give back that way."""
    ledger = _work(lines, payments, asked)
    items: list[tuple[str, Decimal]] = []
    worth = 0
    for line_id, line in lines.items():
        if not line.live or line.net == 0 or line.qty <= 0:
            continue
        done = ledger.done.get(line_id, Decimal(0))
        if _whole(line.qty):
            qty = line.qty - line.free - done
            if qty <= 0 or not _whole(qty):
                continue
        elif done == 0:
            qty = line.qty
        else:
            continue
        share = unit_share(line, done, qty)
        if share is None:
            continue
        items.append((line_id, qty))
        worth += share
    if not items or len(items) > DISH_REFUND_ITEMS_MAX:
        return None
    parts: list[Part] = []
    still = worth
    for payment_id, pay in payments.items():
        have = ledger.left.get(payment_id, 0)
        if pay.reversed or have <= 0:
            continue
        tip = pay.tip if payment_id not in ledger.tips_back and have >= pay.tip else 0
        amount = min(have - tip, still)
        still -= amount
        if amount + tip > 0:
            parts.append(Part(payment_id=payment_id, amount=amount, tip=tip))
    if still > 0 or not parts:
        return None
    return Plan(items=tuple(items), parts=tuple(parts))


def whole_bill_plan(order: Order) -> Plan | None:
    """`plan` of `order`: its lines in their order, its payments by (`created_at`, id)."""
    lines, payments = _facts(order)
    taken = sorted(order.payments, key=lambda p: (instant_ms(p.created_at), str(p.id)))
    ordered = {str(p.id): payments[str(p.id)] for p in taken}
    parsed = [(e, d) for e in order.events if (d := refund_data(e)) is not None]
    return plan(lines, ordered, (_asked(e, d) for e, d in parsed))
