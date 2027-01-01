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
from collections.abc import Collection, Iterable, Sequence
from decimal import Decimal
from uuid import UUID

from tamal_contracts.money import usd_value
from tamal_contracts.pos import CashMovement, CashMovementKind, DollarRate, Order, Payment, Shift
from tamal_pos_core.correction_chain import chain_fixes
from tamal_pos_core.left_cash import left_pending
from tamal_pos_core.table_cash import (
    _fixes,
    at_table,
    cross_stands,
    hand_in_worth,
    is_cross_receipt,
    is_left_receipt,
    left_stands,
    write_off_stands,
)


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


def _hers(pay: Payment | None, waiter: UUID) -> bool:
    """A dollar payment the waiter took at the table."""
    return pay is not None and pay.usd is not None and at_table(pay) and pay.created_by == waiter


def _covered_here(
    shift_id: UUID, cash_movements: Sequence[CashMovement], by_id: dict[UUID, Payment]
) -> list[Payment]:
    """The dollar payments the shift's standing receipts receive whole: a `cash_in` from a waiter
    (`from_staff_id`) that lists them (`covers_payment_ids`; one of another open shift's cash only
    while it stands there, `cross_stands`), whose amount with the corrections of its chain
    (`chain_fixes`, as the drawer's expected cash counts them) still reaches what every payment
    of hers it names is worth (`hand_in_worth`). A receipt below that brings none of her dollars:
    the cashier did not get all it names (the rule `table_cash` reads as `short`)."""
    mine = [m for m in cash_movements if m.shift_id == shift_id]
    fixes = chain_fixes(mine)
    got: list[Payment] = []
    for m in mine:
        who = m.from_staff_id
        if m.kind is not CashMovementKind.cash_in or who is None or not m.covers_payment_ids:
            continue
        if is_cross_receipt(m) and not cross_stands(m):
            continue
        named = [by_id[i] for i in m.covers_payment_ids if i in by_id]
        named = [x for x in named if at_table(x) and x.created_by == who]
        if m.amount + fixes.get(m.id, 0) >= sum(hand_in_worth(x) for x in named):
            got += [x for x in named if _hers(x, who)]
    return got


def _left_here(
    shift_id: UUID,
    cash_movements: Sequence[CashMovement],
    shifts: Iterable[Shift],
    by_id: dict[UUID, Payment],
) -> list[Payment]:
    """The dollar payments closed shifts left with a waiter (`ShiftClose.hand_ins_left`, its
    listed `payments`) that this shift's drawer received: the standing receipts of that cash
    (`is_left_receipt`, `left_stands`, with their standing corrections) and the standing
    write-offs of it (`write_off_stands`), in order of `created_at` then id, first reach what the
    close left with her (`left_cash.left_pending`) at a receipt of this shift. All her left
    dollars go with the receipt that completes it; a partial receipt brings none (she may still
    hold them), and one completed by a write-off brings them to no drawer. A payment another open
    shift's standing receipt covers (`is_cross_receipt`) is that drawer's, never left. A close
    that lists no payments (before v0.100.0) names no dollars."""
    fixes = _fixes(m for m in cash_movements if left_stands(m))
    away = {
        i
        for m in cash_movements
        if is_cross_receipt(m) and cross_stands(m)
        for i in m.covers_payment_ids or ()
    }
    got: list[Payment] = []
    for closed in shifts:
        close = closed.close
        for left in close.hand_ins_left if close is not None else ():
            if not left.payments:
                continue
            owed = left_pending(closed.id, left, cash_movements)
            taking = sorted(
                (
                    m
                    for m in cash_movements
                    if m.from_shift_id == closed.id
                    and m.from_staff_id == left.staff_id
                    and ((is_left_receipt(m) and left_stands(m)) or write_off_stands(m))
                ),
                key=lambda m: (m.created_at, str(m.id)),
            )
            running = 0
            for m in taking:
                running += m.amount + (fixes.get(m.id, 0) if is_left_receipt(m) else 0)
                if owed > 0 and running >= owed:
                    if is_left_receipt(m) and m.shift_id == shift_id:
                        ids = [x.payment_id for x in left.payments if x.payment_id not in away]
                        got += [by_id[i] for i in ids if _hers(by_id.get(i), left.staff_id)]
                    break
    return got


def usd_moves(
    shift_id: UUID,
    close_at: dt.datetime | None,
    counted: Iterable[Payment],
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    shifts: Iterable[Shift] = (),
    late: Collection[UUID] = (),
) -> tuple[int, int]:
    """What the dollar payments do to a drawer: (pesos, US cents). `close_at` is the shift's
    close (None: open), `counted` its counted payments (`shifts.counted_payments_of`: live, or
    reversed after the close), `orders` every order the receipts may name, `shifts` the
    location's shifts the caller holds (closed ones may have left a waiter's dollars), `late` the
    payment ids whose reversal the server stored after it stored this shift's close
    (`shifts.late_reversals`).

    - A counted dollar payment taken at the drawer: the guest's dollars are no pesos, so the
      pesos lose `tendered` (they keep `amount + tip - tendered`, the change given in pesos);
      the dollars gain `usd.amount`. One reversed after the close stays in that close's money,
      its dollars included; the drawer that reverses it gives back `amount + tip` in pesos
      (`shifts.reversed_out_of`), and no dollars move.
    - One reversed before the close is as if it was never taken, as any cash: not counted, no
      peso and no dollar effect.
    - One a waiter took at the table: in the drawer whose standing receipt from her receives it
      whole (`_covered_here`), or, left with her by a closed shift, whose receipt completes what
      that close left (`_left_here`); each payment once per drawer: the pesos lose `tendered`
      (the receipt added its peso worth), the dollars gain `usd.amount`. Reversed before this
      drawer's close, as if never taken (the receipt's peso worth goes back through
      `table_cash`), unless the server stored that reversal after it stored the close (`late`):
      a backdated reversal never rewrites a closed corte. Not received yet: in no drawer."""
    pesos = usd = 0
    for pay in counted:
        if pay.usd is not None and not at_table(pay):
            assert pay.tendered is not None  # `Payment` holds it with `usd`
            pesos -= pay.tendered
            usd += pay.usd.amount
    movements = list(cash_movements)
    by_id = {pay.id: pay for order in orders for pay in order.payments}
    seen: set[UUID] = set()
    for pay in [
        *_covered_here(shift_id, movements, by_id),
        *_left_here(shift_id, movements, shifts, by_id),
    ]:
        if pay.id in seen:
            continue
        gone = pay.reversal
        before_close = close_at is None or gone is None or gone.at <= close_at
        if gone is not None and before_close and pay.id not in late:
            continue  # reversed before this drawer's close: never taken
        seen.add(pay.id)
        assert pay.usd is not None and pay.tendered is not None
        pesos -= pay.tendered
        usd += pay.usd.amount
    return pesos, usd
