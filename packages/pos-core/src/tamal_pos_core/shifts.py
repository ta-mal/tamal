"""The cash of a shift, from the documents (money rule 14).

A shift does not hold its own payments: they are on the orders, each with its `shift_id`. So
the cash a drawer should have is worked out from three kinds of documents: the shift, every
order with a payment for it, and its cash movements. That is exactly what a snapshot carries
for an open shift (`open_orders`, `shift_orders`, `cash_movements`), so a device that starts in
the middle of a shift gets the same number as the server.
"""

from collections.abc import Iterable

from tamal_contracts.money import expected_cash
from tamal_contracts.pos import (
    CashMovement,
    CashMovementKind,
    Order,
    OrderStatus,
    Payment,
    PaymentMethod,
    Shift,
    ShiftStatus,
    SyncFlag,
)


def standing_float(shift: Shift) -> int:
    """The opening float that stands (contract 03 section 5.1 rule 6, v0.8): a person's
    resolution, else the kept opening's. A held shift keeps its last resolution's."""
    return shift.opening_float if shift.resolution is None else shift.resolution.opening_float


def standing_count(shift: Shift) -> int | None:
    """The count that stands: a resolution's count; else, while the shift is held
    (`sync_conflict`), the kept close's; else the standing recount's (`Shift.recount`: the last
    one that stood, in the order the server applied them), or the close's. A recount that did
    not qualify held the shift when it arrived (`merge.merge_shift`)."""
    resolution = shift.resolution
    if resolution is not None and resolution.counted_cash is not None:
        return resolution.counted_cash
    if shift.close is None:
        return None
    held = SyncFlag.sync_conflict in shift.flags
    recount = None if held or shift.recount is None else shift.recount.close
    return (recount or shift.close).counted_cash


def live_payments_of(shift: Shift, orders: Iterable[Order]) -> list[Payment]:
    """The payments taken for a shift that were not reversed, whatever their order's status."""
    return [
        payment
        for order in orders
        for payment in order.payments
        if payment.shift_id == shift.id and payment.reversal is None
    ]


def counted(shift: Shift, payment: Payment) -> bool:
    """Whether a payment that names `shift` is in its money (since v0.10, #377): it was taken
    by the shift's close, if it closed, and it is live or was reversed after that close. So a
    closed shift's money is what its cashier counted: a refund after the close stays in it, a
    payment taken after the close is in none of it (the report's `after_close` lists both;
    contract 03 section 5.5 rule 3)."""
    close = shift.close
    if close is not None and payment.created_at > close.at:
        return False
    if payment.reversal is None:
        return True
    return close is not None and payment.reversal.at > close.at


def counted_payments_of(shift: Shift, orders: Iterable[Order]) -> list[Payment]:
    """The payments in the shift's money: those taken by its close (all, while it is open),
    live or reversed after the close (`counted`)."""
    return [
        payment
        for order in orders
        for payment in order.payments
        if payment.shift_id == shift.id and counted(shift, payment)
    ]


def expected_cash_of(
    shift: Shift, orders: Iterable[Order], cash_movements: Iterable[CashMovement]
) -> int:
    """What should be in the drawer: the opening float, plus the counted cash payments
    (amount and tip; `counted_payments_of`: none taken after a close), plus what came in,
    minus what went out and what was withdrawn, plus the signed effect of the corrections.
    Orders and movements of other
    shifts are ignored."""
    cash = sum(
        payment.amount + payment.tip
        for payment in counted_payments_of(shift, orders)
        if payment.method is PaymentMethod.cash
    )
    by_kind = dict.fromkeys(CashMovementKind, 0)
    for movement in cash_movements:
        if movement.shift_id == shift.id:
            by_kind[movement.kind] += movement.amount
    return expected_cash(
        standing_float(shift),
        cash,
        by_kind[CashMovementKind.cash_in],
        by_kind[CashMovementKind.cash_out],
        by_kind[CashMovementKind.withdrawal],
        corrections=by_kind[CashMovementKind.correction],
    )


def orders_of_open_shifts(orders: Iterable[Order], shifts: Iterable[Shift]) -> list[Order]:
    """What a snapshot sends as `shift_orders`: every order that is no longer open and has a
    payment (reversed or not) for one of these shifts. The open orders travel apart."""
    open_ids = {shift.id for shift in shifts if shift.close is None}
    return [
        order
        for order in orders
        if order.status is not OrderStatus.open
        and any(payment.shift_id in open_ids for payment in order.payments)
    ]


def payment_shifts(orders: Iterable[Order], shifts: Iterable[Shift]) -> list[Shift]:
    """What a snapshot sends as `payment_shifts` (since v0.10, #380): the shifts among
    `shifts` (the location's) that are not open and that a payment of `orders` names, by id.
    With them a device
    that starts in the middle of a shift knows every shift its orders were paid into, so its
    own report lists no false stray and decides each sale as the server does."""
    named = {payment.shift_id for order in orders for payment in order.payments}
    return sorted(
        (s for s in shifts if s.id in named and s.status is not ShiftStatus.open),
        key=lambda s: s.id,
    )


def kitchen_voids(orders: Iterable[Order]) -> tuple[int, int]:
    """The voids a report counts, and the gross they took off: lines that were voided after
    a station received them. A line taken back before it was sent, and a line another line
    replaced, are corrections of a ticket nobody cooked, not voids."""
    voided = [
        line
        for order in orders
        for line in order.lines
        if line.void is not None and line.sent_at is not None
    ]
    return len(voided), sum(line.amounts.gross for line in voided)
