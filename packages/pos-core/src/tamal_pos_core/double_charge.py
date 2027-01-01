"""TM-2151 (proposed, recommended default (waiter loop r130)): a check charged twice.

Two tablets charge the same bill seconds apart. The server stores both payments (contract 03
section 5.1: payments are added by id and never rewritten), and the order is `sync_conflict` (a
check paid more than it owes, `flags.needs_a_person`). This names which payment is the extra one,
so the tablet that took it can offer to take it back ("Deshacer mi cobro", the charger's own undo,
`undo_charge`) and a manager sees it (Alertas, Caja) until it is taken back.

A payment is extra when the live payments of its check taken before it (by `created_at`, then by
id) already covered the check's total: the whole payment is more than the bill asked for. The
payment that covered it is the one the notice names ("Esta cuenta ya la cobró Ana a las 14:28").
The rule reads the merged document only, never the order of arrival, so both arrival orders name
the same payment. A payment that only partly overpays (two part payments that crossed) is not
named: taking it back would leave the bill owing, so it stays `sync_conflict`'s, for a manager.
A check with nothing to pay (a $0.00 close) names none either.

Shared cases: `packages/api-contracts/vectors/double_charge.json`, read by
`packages/pos-core/tests/test_double_charge_2151.py` and the tablet's twin
(`apps/app/src/local/doubleCharge.vectors.test.ts`).
"""

import datetime as dt
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, Payment


@dataclass(frozen=True, slots=True)
class DoubleCharge:
    """One extra payment, and the payment that had already covered its check."""

    check_id: UUID
    payment_id: UUID
    """The extra payment: its taker may take it back by id (a reversal, never a rewrite)."""
    amount: int
    """What it applied to the check, in centavos: all of it is more than the bill owed."""
    tip: int
    """Its tip, in centavos: taken back with it."""
    by: UUID
    at: dt.datetime
    first_payment_id: UUID
    """The payment that covered the check before the extra one."""
    first_by: UUID
    first_at: dt.datetime


def _when(payment: Payment) -> tuple[dt.datetime, str]:
    return (payment.created_at, str(payment.id))


def double_charges(order: Order) -> list[DoubleCharge]:
    """The extra payments of `order` as merged now, in the order they were taken."""
    totals = {check.id: check.totals.total for check in order.checks}
    live: dict[UUID, list[Payment]] = {}
    for payment in order.payments:
        if payment.reversal is None and payment.check_id in totals:
            live.setdefault(payment.check_id, []).append(payment)
    found: list[DoubleCharge] = []
    for check_id, payments in live.items():
        total = totals[check_id]
        if total <= 0:
            continue
        paid = 0
        covered_by: Payment | None = None
        for payment in sorted(payments, key=_when):
            if covered_by is not None:
                found.append(
                    DoubleCharge(
                        check_id=check_id,
                        payment_id=payment.id,
                        amount=payment.amount,
                        tip=payment.tip,
                        by=payment.created_by,
                        at=payment.created_at,
                        first_payment_id=covered_by.id,
                        first_by=covered_by.created_by,
                        first_at=covered_by.created_at,
                    )
                )
                continue
            paid += payment.amount
            if paid >= total:
                covered_by = payment
    found.sort(key=lambda each: (each.at, str(each.payment_id)))
    return found
