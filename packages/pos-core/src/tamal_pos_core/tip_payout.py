"""#1576 (proposed, recommended default "propina-tuya"): the cashier pays a waiter her card tips
from the drawer when she hands in her cash ("Recibir").

A payout is a `tip_payout` cash movement that names the waiter (`from_staff_id`) and the card
payments whose tips it pays (`covers_payment_ids`). It is a fact added by id and never changed:

- it leaves its own drawer like a `cash_out` (`shifts.expected_cash_of`), whatever its flags,
  since the cash went;
- a card payment's tip is paid by the earliest payout that names it, by (`created_at`, id), so
  every device and the server agree on what is still owed in any order of arrival
  (`tips_paid_of`); never by one held as not a cashier's (`payout_stands`);
- a later payout that names a tip already paid is stored and flagged `duplicate_hand_in` when it
  arrives (`flags._covered_twice`, through `table_cash.covered_payments_of`), for a manager.

The server does not check a payout's amount against the tips it names, nor that they are the
named waiter's: a tablet pushes its cash before its orders, so the card payments may not be on
the server yet when it arrives. The corte lists every payout with the waiter it paid, as it lists
any cash out. Pure.
"""

# TODO: #1591: flag a payout whose amount is not the sum of the tips it names, or whose payments
# are not the named waiter's, once both are on the server; and a cashier paying herself; and
# match payouts only against payouts, receipts only against receipts (`covered_payments_of`).
# TODO: #1592: flag a card refund after a payout paid its tip.

from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.pos import CashMovement, CashMovementKind, Order
from tamal_pos_core.table_cash import cross_stands


def is_tip_payout(movement: CashMovement) -> bool:
    """A payout of a waiter's card tips from the drawer."""
    return movement.kind is CashMovementKind.tip_payout


def payout_stands(movement: CashMovement) -> bool:
    """Security review: a payout that pays the tips it names: not one held as not a cashier's
    (`permission_missing`, `identity_unverified`, `unknown_staff`), so a waiter's own tablet
    cannot mark tips paid. One held still took its cash from its drawer."""
    return is_tip_payout(movement) and cross_stands(movement)


def tips_paid_of(
    cash_movements: Iterable[CashMovement], staff_id: UUID | None = None
) -> dict[UUID, UUID]:
    """By card payment id, the payout that paid its tip: the earliest standing one that names it,
    by (`created_at`, id); given `staff_id`, only payouts to that waiter (what her "ya te las
    pagó" counts; what is still owed reads every standing payout, whoever it names). Any order of
    the movements ends the same. The app's `tipsPaidOf`."""
    got: dict[UUID, UUID] = {}
    payouts = [
        m
        for m in cash_movements
        if payout_stands(m) and (staff_id is None or m.from_staff_id == staff_id)
    ]
    for m in sorted(payouts, key=lambda m: (m.created_at, str(m.id))):
        for i in m.covers_payment_ids or ():
            got.setdefault(i, m.id)
    return got


def payouts_of_orders(
    cash_movements: Iterable[CashMovement], orders: Iterable[Order]
) -> list[CashMovement]:
    """What a snapshot sends beside `orders` (since v0.120.0): every payout that names a payment
    of one of them, whatever shift paid it, by id. Without one paid in a shift that has closed
    since, a device would show those tips as still owed and its cashier would pay them again.
    The real API's `sync_read._TIP_PAYOUTS`."""
    ids = {pay.id for order in orders for pay in order.payments}
    return sorted(
        (m for m in cash_movements if is_tip_payout(m) and ids & set(m.covers_payment_ids or ())),
        key=lambda m: str(m.id),
    )
