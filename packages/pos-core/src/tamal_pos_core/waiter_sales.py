"""#1640 (proposed, recommended default "venta-por-cobro"): whose sale a closed bill is, by the
same verified hand-overs that decide whose tips are whose (`hand_overs`, #1602).

- Each standing payment (no reversal) of the bill is the sale of who held the table when it was
  taken (`waiter_at`), for its amount (never its tip), taken in (clock, id) order and stopped at
  the bill's total, so the shares never add up to more than the total.
- What the payments leave of the total (a bill with nothing to pay or paid outside, or one a
  discount changed after a payment) is the sale of who held it when it closed
  (`holder_at_close`: the last counted hand-over's `to`, or who opened it). That person's is
  also the bill's "cuenta cobrada".

So a hand-over the server could not verify moves no sale, as it moves no tip, and the waiters'
shares of a bill add up to its total. A holder that is no id in its canonical spelling is
nobody: that share is nobody's. It reads only the order's facts and the server's marks, which
are set once, so every device and the server agree in any order of arrival. The app's
`apps/app/src/local/waiterSales.ts` (Mi turno's "Mis ventas"). Pure.
"""

from uuid import UUID

from tamal_contracts.pos import Order
from tamal_pos_core.hand_overs import _ms, canonical_staff, counted_hand_overs, waiter_at
from tamal_pos_core.walkout import sale_total


def holder_at_close(order: Order) -> UUID | None:
    """Who holds the order by the hand-overs that count: the last one's `to`, or who opened it.
    Never `assigned_to` (a reassign or a hand-over the server could not verify moves nothing)."""
    chain = counted_hand_overs(order)
    return canonical_staff(chain[-1].to if chain else str(order.opened_by))


# TODO: #1646 flag a payment dated back into an earlier holder's time: since #1757 the server's
# `GET /v1/reports/sales?group_by=staff` uses this rule, so such a payment moves a sale there too.
def sales_by_waiter(order: Order) -> dict[UUID, int]:
    """The bill's total (`totals.total`, no tip) by who sold it, in centavos (see the module).
    Only people with a share above 0. #1994 (proposed): a walkout's unpaid rest is nobody's
    sale (`walkout.sale_total`), so the holder at the close is never credited it."""
    left = sale_total(order)
    shares: dict[UUID, int] = {}
    standing = sorted(
        (pay for pay in order.payments if pay.reversal is None),
        key=lambda pay: (_ms(pay.created_at), str(pay.id)),
    )
    for pay in standing:
        part = min(pay.amount, left)
        if part <= 0:
            break
        left -= part
        who = waiter_at(order, pay.created_at)
        if who is not None:
            shares[who] = shares.get(who, 0) + part
    holder = holder_at_close(order)
    if left > 0 and holder is not None:
        shares[holder] = shares.get(holder, 0) + left
    return {who: amount for who, amount in shares.items() if amount > 0}
