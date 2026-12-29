"""TM-2105 (proposed, recommended default, waiter loop r116): payments in US dollars.

A manager sets a location's dollar rate for the business day (`DollarRate`, a history that is
never edited); a dollar payment (`Payment.usd`) is cash whose `tendered` is its dollars' peso
value (`money.usd_value`). A sale already made is never refused: a new dollar payment whose rate
is not one that stood around its `created_at`, or whose `tendered` is not its dollars' peso
value, is stored as it came and flagged `dollar_rate_mismatch` (`rate_mismatch`).

The corte counts dollars apart (`shifts.expected_usd_of`; `usd_moves` here): pure, so the
server's corte and the tablet's work it out alike (vectors `dollars.json`).
"""

import datetime as dt
from collections.abc import Iterable, Sequence
from decimal import Decimal
from uuid import UUID

from tamal_contracts.money import usd_value
from tamal_contracts.pos import CashMovement, CashMovementKind, DollarRate, Order, Payment
from tamal_pos_core.table_cash import at_table, cross_stands, is_cross_receipt


def rates_that_stood(
    rates: Iterable[DollarRate],
    location_id: UUID,
    business_date: dt.date,
    when: dt.datetime,
    tolerance: dt.timedelta,
) -> frozenset[Decimal]:
    """The rates a payment made at `when` may carry: of the location's entries for
    `business_date`, by `set_at`, the one standing at `when - tolerance` and every one set from
    then to `when + tolerance`; the ones that turned dollars off (null) left out."""
    day = sorted(
        (r for r in rates if r.location_id == location_id and r.business_date == business_date),
        key=lambda r: r.set_at,
    )
    start, end = when - tolerance, when + tolerance
    before = [r for r in day if r.set_at <= start]
    inside = [r for r in day if start < r.set_at <= end]
    stood = ([before[-1]] if before else []) + inside
    return frozenset(r.rate for r in stood if r.rate is not None)


def rate_mismatch(
    stored: Order | None,
    merged: Order,
    rates: Sequence[DollarRate],
    tolerance: dt.timedelta,
) -> bool:
    """Whether a dollar payment new to the server (not in `stored`) carries a rate that did not
    stand for the order's business day around its `created_at` (`rates_that_stood`), or a
    `tendered` that is not its dollars' peso value at its own rate."""
    held = {pay.id for pay in stored.payments} if stored is not None else set()
    for pay in merged.payments:
        if pay.usd is None or pay.id in held:
            continue
        allowed = rates_that_stood(
            rates, merged.location_id, merged.business_date, pay.created_at, tolerance
        )
        if pay.usd.rate not in allowed or pay.tendered != usd_value(pay.usd.amount, pay.usd.rate):
            return True
    return False


def _received_here(
    shift_id: UUID, cash_movements: Iterable[CashMovement]
) -> set[tuple[UUID, UUID]]:
    """(payment id, waiter) of every payment a standing receipt of the shift names: a `cash_in`
    from a waiter (`from_staff_id`) that lists it (`covers_payment_ids`); one of another open
    shift's cash only while it stands there (`cross_stands`)."""
    return {
        (paid, m.from_staff_id)
        for m in cash_movements
        if m.shift_id == shift_id
        and m.kind is CashMovementKind.cash_in
        and m.from_staff_id is not None
        and (not is_cross_receipt(m) or cross_stands(m))
        for paid in m.covers_payment_ids or ()
    }


def usd_moves(
    shift_id: UUID,
    close_at: dt.datetime | None,
    counted: Iterable[Payment],
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
) -> tuple[int, int]:
    """What the dollar payments do to a drawer: (pesos, US cents). `close_at` is the shift's
    close (None: open), `counted` its counted payments (`shifts.counted_payments_of`: live, or
    reversed after the close), `orders` every order the receipts may name.

    - A counted dollar payment taken at the drawer: the guest's dollars are no pesos, so the
      pesos lose `tendered` (they keep `amount + tip - tendered`, the change given in pesos);
      the dollars gain `usd.amount`. One reversed after the close stays in that close's money,
      its dollars included; the drawer that reverses it gives back `amount + tip` in pesos
      (`shifts.reversed_out_of`), and no dollars move.
    - One reversed before the close is as if it was never taken, as any cash: not counted, no
      peso and no dollar effect.
    - One a waiter took at the table: in the drawer whose standing receipt from her names it
      (each payment once per drawer): the pesos lose `tendered` (her receipt added its peso
      worth), the dollars gain `usd.amount`; reversed before this drawer's close, as if never
      taken (the receipt's peso worth goes back through `table_cash`). Not received yet: in no
      drawer."""
    pesos = usd = 0
    for pay in counted:
        if pay.usd is not None and not at_table(pay):
            assert pay.tendered is not None  # `Payment` holds it with `usd`
            pesos -= pay.tendered
            usd += pay.usd.amount
    received = _received_here(shift_id, cash_movements)
    seen: set[UUID] = set()
    for order in orders:
        for pay in order.payments:
            if pay.usd is None or not at_table(pay) or pay.id in seen:
                continue
            gone = pay.reversal
            if gone is not None and not (close_at is not None and close_at < gone.at):
                continue  # reversed before this drawer's close: never taken

            if (pay.id, pay.created_by) in received:
                seen.add(pay.id)
                assert pay.tendered is not None
                pesos -= pay.tendered
                usd += pay.usd.amount
    return pesos, usd
