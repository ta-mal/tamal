"""The cash of a shift, from the documents (money rule 14).

A shift does not hold its own payments: they are on the orders, each with its `shift_id`. So
the cash a drawer should have is worked out from three kinds of documents: the shift, every
order with a payment for it, and its cash movements. That is exactly what a snapshot carries
for an open shift (`open_orders`, `shift_orders`, `cash_movements`), so a device that starts in
the middle of a shift gets the same number as the server.
"""

import datetime as dt
from collections.abc import Collection, Iterable, Mapping
from typing import Final
from uuid import UUID

from tamal_contracts.money import expected_cash
from tamal_contracts.pos import (
    CashMovement,
    CashMovementKind,
    DishRefund,
    Order,
    OrderStatus,
    Payment,
    PaymentMethod,
    Shift,
    ShiftStatus,
    SyncFlag,
)
from tamal_contracts.sync import LEFT_SHIFTS_DAYS, LEFT_SHIFTS_OWED_MAX
from tamal_pos_core.change_fix import drawer_change_fixed
from tamal_pos_core.correction_chain import chain_fixes, uncounted_corrections
from tamal_pos_core.corte_voids import kitchen_voids as kitchen_voids
from tamal_pos_core.dish_refund import cash_out, drawer_refunds
from tamal_pos_core.dollars import usd_moves
from tamal_pos_core.left_cash import left_by_close
from tamal_pos_core.table_cash import (
    TableCash,
    cross_stands,
    given_back,
    hand_in_worth,
    is_cross_receipt,
    received_after_close,
    table_cash,
    written_off_after_close,
)
from tamal_pos_core.table_cash import at_table as at_table
from tamal_pos_core.table_cash import received_from as received_from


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


NEXT_DRAWER_DAYS: Final = 2
"""How many open days after a closed shift's business date the register's next drawer may be
(#385; open days since v0.19, #410, ERMO's "Count open days" of 2026-12-10): `in_drawer_reach`.
The server reads look for it only that far (`order_reads._SHIFT_REPORT`,
`sync_read._DRAWER_ORDERS` and `sync_read._PAYMENT_SHIFTS`, with `drawer_sql.in_reach`), so
every server read that holds the payment puts it in the same drawer, and so does a tablet's own
sum, since its snapshot carries the drawer's shift (`payment_shifts`, #408) and the location
(`closed_weekdays`)."""

NEXT_DRAWER_REACH: Final = 7 * NEXT_DRAWER_DAYS
"""The most calendar days `NEXT_DRAWER_DAYS` open days can span: a location opens at least one
weekday (the database refuses all seven closed, `app.is_closed_weekdays`), so each open day is
at most a week on. The server reads scan this many days of business date, and the rule never
looks further, even for a list of all seven days."""


# closed_weekdays has no history, so an owner's edit moves counted late cash between drawers:
# decided as option A of #469 (proposed, `pos-sync.md`, contract section 8).
def in_drawer_reach(
    closed_on: dt.date, next_on: dt.date, closed_weekdays: Collection[int] = ()
) -> bool:
    """Whether a shift of business date `next_on` may be the next drawer of a register's shift
    closed on `closed_on` (#410): `next_on` is not before it, and it is at most
    `NEXT_DRAWER_DAYS` open days after it. The days strictly between count unless their ISO
    weekday is in `closed_weekdays` (the location's normal closed days, `Location.
    closed_weekdays`); `next_on` itself always counts, since the register opened that day. With
    no closed days this is #385's two calendar days. Never past `NEXT_DRAWER_REACH`."""
    gap = (next_on - closed_on).days  # a difference: no date + days to overflow
    if not 0 <= gap <= NEXT_DRAWER_REACH:
        return False
    # closed_on + n < next_on for every n below gap, so no date here overflows
    between = sum(
        1
        for n in range(1, gap)
        if (closed_on + dt.timedelta(n)).isoweekday() not in closed_weekdays
    )
    return min(gap, 1) + between <= NEXT_DRAWER_DAYS


def _drawer(payment: Payment, known: dict[UUID, Shift], closed_weekdays: Collection[int]) -> UUID:
    return _drawer_at(payment.shift_id, payment.created_at, known, closed_weekdays)


def drawer_at(
    shift_id: UUID,
    when: dt.datetime,
    shifts: Iterable[Shift],
    *,
    closed_weekdays: Collection[int] = (),
) -> UUID:
    """#1679: `drawer_of`'s rule for money that names `shift_id` at `when` (a dish refund)."""
    return _drawer_at(shift_id, when, {s.id: s for s in shifts}, closed_weekdays)


def _drawer_at(
    shift_id: UUID, when: dt.datetime, known: dict[UUID, Shift], closed_weekdays: Collection[int]
) -> UUID:
    named = known.get(shift_id)
    if named is None or named.close is None or when <= named.close.at:
        return shift_id
    reach = [
        s
        for s in known.values()
        if s.location_id == named.location_id
        and s.device_id == named.device_id
        and in_drawer_reach(named.business_date, s.business_date, closed_weekdays)
    ]
    then = [s for s in reach if s.opened_at <= when and (s.close is None or when <= s.close.at)]
    if then:
        latest = max(s.opened_at for s in then)
        return min(s.id for s in then if s.opened_at == latest)
    after = [s for s in reach if s.opened_at > when]
    if not after:
        return named.id
    first = min(s.opened_at for s in after)
    return min(s.id for s in after if s.opened_at == first)


def drawer_of(
    payment: Payment, shifts: Iterable[Shift], *, closed_weekdays: Collection[int] = ()
) -> UUID:
    """The shift whose drawer holds a payment's money (since v0.10, review R2-M1 of #377): a
    drawer stays its shift's until the next shift opens on that register. A payment that names
    a shift of `shifts` and was taken after that shift's close is the money of a shift of the
    same location on the same register (`device_id`), of a business date from the closed
    shift's to `NEXT_DRAWER_DAYS` open days after it (#385; open days since v0.19, #410:
    `in_drawer_reach` with the location's `closed_weekdays`): the one open when it was taken
    (`opened_at <= created_at`, and no close or `close.at >= created_at`; the latest opened,
    then the lowest id); with none open then, since v0.23 the first opened after it was taken
    (`opened_at > created_at`; the earliest opened, then the lowest id), the drawer the cash
    is handed in to (ERMO's #410 example: taken on a closed Sunday, it is Wednesday's); with
    neither, still the closed shift's. Every other payment is the money of the shift it names
    (contract 03 section 5.5 rule 3). `shifts` are the location's shifts the caller holds: the
    named one, and the ones opened after it on its register."""
    return _drawer(payment, {s.id: s for s in shifts}, closed_weekdays)


def _counted(
    shift: Shift, payment: Payment, known: dict[UUID, Shift], closed_weekdays: Collection[int]
) -> bool:
    if _drawer(payment, known, closed_weekdays) != shift.id:
        return False
    if payment.reversal is None:
        return True
    close = shift.close
    return close is not None and payment.created_at <= close.at < payment.reversal.at


def counted(
    shift: Shift,
    payment: Payment,
    shifts: Iterable[Shift],
    *,
    closed_weekdays: Collection[int] = (),
) -> bool:
    """Whether a payment is in `shift`'s money (since v0.10, #377): its drawer is the shift's
    (`drawer_of`, with `shifts` the location's others), and it is live, or it was taken by the
    shift's close and reversed after it. So a closed shift's money is what its cashier counted:
    a refund after the close stays in it; a payment taken after the close and reversed is in
    no money, since neither it nor its refund was counted, unless it went into the drawer of
    the register's next shift and was reversed after that shift's close: that cashier counted
    the cash, so it stays in that drawer's money (the report's `after_close` lists them;
    contract 03 section 5.5 rule 3). `closed_weekdays` are the location's (`drawer_of`)."""
    known = {s.id: s for s in shifts} | {shift.id: shift}
    return _counted(shift, payment, known, closed_weekdays)


def counted_payments_of(
    shift: Shift,
    orders: Iterable[Order],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
) -> list[Payment]:
    """The payments of `orders` in the shift's money (`counted`): `shifts` are the location's
    other shifts the caller holds, so a payment into a closed shift of the same register taken
    while this one was open is in it (`drawer_of`, with the location's `closed_weekdays`)."""
    known = {s.id: s for s in shifts} | {shift.id: shift}
    return [
        payment
        for order in orders
        for payment in order.payments
        if _counted(shift, payment, known, closed_weekdays)
    ]


def reversed_out_of(
    shift: Shift,
    orders: Iterable[Order],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
) -> list[Payment]:
    """#1475: the payments of `orders` whose drawer is the shift's (`drawer_of`) that were
    reversed out of its money (not `counted`): a waiter's cash at the table among them that this
    drawer received was paid back from it (`table_cash`, #1824)."""
    known = {s.id: s for s in shifts} | {shift.id: shift}
    return [
        payment
        for order in orders
        for payment in order.payments
        if payment.reversal is not None
        and _drawer(payment, known, closed_weekdays) == shift.id
        and not _counted(shift, payment, known, closed_weekdays)
    ]


def late_reversals(
    shift: Shift,
    close_stored: dt.datetime | None,
    reversals_stored: Mapping[UUID, dt.datetime],
) -> frozenset[UUID]:
    """#1824 (review round 2; #1560's rule, kept): the payment ids whose reversal the server
    stored after it stored `shift`'s close (both by its own clock). A reversal's `at` is the
    clock of the device that made it, so it can be dated inside a closed shift; one stored after
    the close never lowers what that close counted (`reverted_received_here`). Empty for an open
    shift, or with no receipt of the close (a tablet's own sum)."""
    if shift.close is None or close_stored is None:
        return frozenset()
    return frozenset(pay for pay, stored in reversals_stored.items() if stored > close_stored)


def reverted_received_here(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
    late: Collection[UUID] = (),
) -> dict[UUID, int]:
    """#1824 (proposed, "revertido-no-se-entrega"): by waiter, what this drawer gives back of
    her cash at the table of another open shift's money that its standing receipts of her cash
    there received (`is_cross_receipt`, `cross_stands`, #1511, naming her and that shift) and
    that was reversed out of that shift's money since (its drawer is the shift the receipt names,
    `reversed_out_of`). Out of its expected cash, and on its corte (`HandIn.reverted`).

    - Each payment counts at its worth (`hand_in_worth`); one reversed after its drawer's close
      stays in the money that close counted (rule 3), and one reversed after this shift's close
      stays in what this close counted, as a closed drawer's money does: by the reversal's
      `at`, and (review round 2, server only) one in `late`, whose reversal the server stored
      after it stored this shift's close (`late_reversals`), however the device dated it, so a
      backdated reversal never lowers a stored close.
    - Security review round 1: never more than what those receipts (with their corrections) took
      in from her of that shift (only the ones that name such a payment, skeptic round 3), so
      a receipt naming a payment it never received (a short one,
      or a second hand-in of a payment her own drawer received, `duplicate_hand_in`) cannot
      make this drawer give back cash it never held.
    - A receipt counts for a payment only when it names the waiter who took it.
    By waiter, every group read from the documents alone: any order of arrival ends the same."""
    known = {s.id: s for s in shifts} | {shift.id: shift}
    listed = [m for m in cash_movements if m.shift_id == shift.id]
    # standing corrections only, as `table_cash` reads what these receipts took in (#1524);
    # security review round 4: through their chain, and never above what the drawer's expected
    # cash counts they took in (every correction of its own, a held one too: `everything`)
    fixes = chain_fixes(listed, cross_stands)
    everything = chain_fixes(listed)
    # (named shift, waiter) -> the receipts, and the payments they cover
    held: dict[tuple[UUID, UUID], list[CashMovement]] = {}
    covers: dict[tuple[UUID, UUID], set[UUID]] = {}
    for m in listed:
        if is_cross_receipt(m) and cross_stands(m):
            assert m.from_shift_id is not None and m.from_staff_id is not None
            key = (m.from_shift_id, m.from_staff_id)
            held.setdefault(key, []).append(m)
            covers.setdefault(key, set()).update(m.covers_payment_ids or ())
    # (named shift, waiter) -> her reversed payments these receipts name, and her live ones
    gone: dict[tuple[UUID, UUID], dict[UUID, Payment]] = {}
    live: dict[tuple[UUID, UUID], dict[UUID, int]] = {}
    close = shift.close
    for order in orders:
        for pay in order.payments:
            if not at_table(pay):
                continue
            drawer = known.get(_drawer(pay, known, closed_weekdays))
            if drawer is None or drawer.id == shift.id:
                continue
            key = (drawer.id, pay.created_by)
            if pay.id not in covers.get(key, ()):
                continue
            if pay.reversal is None or _counted(drawer, pay, known, closed_weekdays):
                live.setdefault(key, {})[pay.id] = hand_in_worth(pay)
                continue
            if close is not None and (close.at < pay.reversal.at or pay.id in late):
                # TODO: #1832 decide who pays the guest back when this close counted the cash
                # and the shift it was charged in is still open (no drawer gives it back now)
                continue
            gone.setdefault(key, {})[pay.id] = pay
    back: dict[UUID, int] = {}
    for key in sorted(gone, key=str):
        # reviews rounds 1 to 3: only what its receipts made before the reversal took in of
        # those payments, after the live ones they name (`given_back`, as `table_cash` reads it)
        mine = live.get(key, {})
        given = min(
            given_back(held[key], gone[key], mine, fixes),
            given_back(held[key], gone[key], mine, everything),
        )
        if given > 0:
            back[key[1]] = back.get(key[1], 0) + given
    return back


def table_cash_of(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
    in_money: Iterable[Payment] | None = None,
) -> TableCash:
    """`table_cash` of the shift from its orders (`in_money`: its counted payments, when the
    caller leaves some out, as the corte does a QR payment in review)."""
    listed = list(orders)
    held = list(shifts)
    counted = (
        counted_payments_of(shift, listed, shifts=held, closed_weekdays=closed_weekdays)
        if in_money is None
        else list(in_money)
    )
    out = reversed_out_of(shift, listed, shifts=held, closed_weekdays=closed_weekdays)
    return table_cash(shift, counted, out, cash_movements)


def dish_refunds_of(
    shift: Shift,
    orders: Iterable[Order],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
) -> list[DishRefund]:
    """#1679 (proposed): the dish refunds of the shift's location's `orders` whose drawer is
    `shift`'s (`drawer_at` of the refund's `shift_id` and `at`)."""
    known = {s.id: s for s in shifts} | {shift.id: shift}
    ours = [o for o in orders if o.location_id == shift.location_id]
    return drawer_refunds(
        ours, shift.id, lambda named, when: _drawer_at(named, when, known, closed_weekdays)
    )


def dish_refund_cash(
    shift: Shift,
    orders: Iterable[Order],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
) -> int:
    """#1679: the cash (amount and tip) the shift's drawer gave back for refunded dishes."""
    return cash_out(dish_refunds_of(shift, orders, shifts=shifts, closed_weekdays=closed_weekdays))


def expected_cash_of(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
    late_reversals: Collection[UUID] = (),
) -> int:
    """What should be in the drawer: the opening float, plus the counted cash payments
    (amount and tip; `counted_payments_of`, so with the cash taken into an earlier shift of
    the register after its close while this one was open), plus what came in, minus what went
    out (#1576: a waiter's card tips paid out, `tip_payout`, too) and what was withdrawn, plus
    the signed effect of the corrections (#1758: none of a payout's; #1760: only those that
    correct, through their chain, a movement of this drawer: `uncounted_corrections`), less
    what of a waiter's cash left the drawer again (`table_cash`: a refund of cash it received,
    #1475; #1824: never cash no receipt here covers, nor another drawer's waiters' cash).
    Pesos only: TM-2105, a dollar payment's `tendered` is out of it (`dollars.usd_moves`; its
    dollars are `expected_usd_of`). Orders and movements of other shifts are ignored."""
    listed = list(orders)
    held = list(shifts)
    counted = counted_payments_of(shift, listed, shifts=held, closed_weekdays=closed_weekdays)
    cash = sum(
        payment.amount + payment.tip
        for payment in counted
        if payment.method is PaymentMethod.cash and not at_table(payment)
    )
    # #1810 (proposed, "corregir-cambio"): the change its cashier really gave on those payments
    cash += drawer_change_fixed(listed, {payment.id for payment in counted})
    by_kind = dict.fromkeys(CashMovementKind, 0)
    every = list(cash_movements)
    movements = [m for m in every if m.shift_id == shift.id]
    # #1758, #1760 (proposed): a correction of a payout, or one whose chain leaves the drawer
    fixes = uncounted_corrections(movements)
    for movement in (m for m in movements if m.id not in fixes):
        by_kind[movement.kind] += movement.amount
    # TODO: #1832 leave `late_reversals` out of `out` too, so a reversal stored after this close
    # never lowers it through this drawer's own receipt (#1485's behaviour, kept so far)
    out = reversed_out_of(shift, listed, shifts=held, closed_weekdays=closed_weekdays)
    # #1511: with other shifts' receipts that name this one (what they fell short of); #1576:
    # what the drawer paid back is the sale cash it held (`hand_in_worth`), never her tip
    back = table_cash(shift, counted, out, every).taken_back
    # #1824: another open shift's waiter's cash this drawer received and that was reversed since
    # (`late_reversals`: the server's reversals stored after it stored this close, which never
    # lower it)
    back += sum(
        reverted_received_here(
            shift,
            listed,
            every,
            shifts=held,
            closed_weekdays=closed_weekdays,
            late=late_reversals,
        ).values()
    )
    # #1679 (proposed): a dish refunded in cash from this drawer, with any tip given back
    back += dish_refund_cash(shift, listed, shifts=held, closed_weekdays=closed_weekdays)
    # TM-2105 (proposed): the guest's dollars are no pesos (`dollars.usd_moves`)
    cash += _usd_moves(shift, listed, counted, every, held, late_reversals)[0]
    return expected_cash(
        standing_float(shift),
        cash,
        by_kind[CashMovementKind.cash_in] - back,
        # #1576: a payout of a waiter's card tips leaves the drawer as any cash out
        by_kind[CashMovementKind.cash_out] + by_kind[CashMovementKind.tip_payout],
        by_kind[CashMovementKind.withdrawal],
        corrections=by_kind[CashMovementKind.correction],
    )


def _usd_moves(
    shift: Shift,
    orders: list[Order],
    counted: list[Payment],
    cash_movements: list[CashMovement],
    shifts: list[Shift],
    late: Collection[UUID],
) -> tuple[int, int]:
    """`dollars.usd_moves` of the shift (with the location's shifts: a closed one may have left
    a waiter's dollars)."""
    close_at = shift.close.at if shift.close is not None else None
    known = {s.id: s for s in shifts} | {shift.id: shift}
    return usd_moves(
        shift.id, close_at, counted, orders, cash_movements, shifts=known.values(), late=late
    )


def expected_usd_of(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
    late_reversals: Collection[UUID] = (),
) -> int:
    """TM-2105 (proposed): the US cents that should be in the drawer (contract section 5): the
    dollars of its counted dollar payments taken at the drawer (live, or reversed after its close:
    they stay in that close's money; one reversed before it was never taken), and of those a
    waiter took at the table that a standing receipt of this drawer from her receives whole, or
    whose receipt completes what a closed shift left with her, unless reversed before its close
    (`dollars.usd_moves`; a reversal in `late_reversals`, stored after the close, never counts as
    before it). The arguments are `expected_cash_of`'s."""
    listed = list(orders)
    held = list(shifts)
    counted = counted_payments_of(shift, listed, shifts=held, closed_weekdays=closed_weekdays)
    return _usd_moves(shift, listed, counted, list(cash_movements), held, late_reversals)[1]


def standing_usd_count(shift: Shift) -> int | None:
    """TM-2105 (proposed): the US cents counted by the close that stands (`standing_count`'s
    close: while held the kept one, else the standing recount's or the close's). A recount with
    no dollar count keeps the close's. Null: open, or no dollar count."""
    if shift.close is None:
        return None
    held = SyncFlag.sync_conflict in shift.flags
    recount = None if held or shift.recount is None else shift.recount.close
    if recount is not None and recount.counted_usd is not None:
        return recount.counted_usd
    return shift.close.counted_usd


def orders_of_open_shifts(
    orders: Iterable[Order], shifts: Iterable[Shift], *, closed_weekdays: Collection[int] = ()
) -> list[Order]:
    """What a snapshot sends as `shift_orders`: every order that is no longer open and has a
    payment (reversed or not) for one of the open shifts among `shifts`, or (since v0.10,
    review R2-M1) one in an open shift's drawer (`drawer_of`, with the location's
    `closed_weekdays`): taken into a closed shift of the same register after its close.
    `shifts` are the location's, closed ones included. The open orders travel apart."""
    known = {shift.id: shift for shift in shifts}
    open_ids = {shift.id for shift in known.values() if shift.close is None}
    return [
        order
        for order in orders
        if order.status is not OrderStatus.open
        and any(
            payment.shift_id in open_ids or _drawer(payment, known, closed_weekdays) in open_ids
            for payment in order.payments
        )
    ]


def orders_of_business_day(orders: Iterable[Order], business_date: dt.date) -> list[Order]:
    """What a snapshot also sends as `shift_orders` since v0.97.0 (#1507, proposed): every
    order that is no longer open whose `business_date` is `business_date`, the location's
    business today (its cutoff applied, `app.business_today`). A waiter's "Mi turno" counts her
    day's sales and tips, so a cashier's close must not take them off a tablet that downloads a
    snapshot later; with them `payment_shifts` names the closed shifts they were paid into."""
    return [
        order
        for order in orders
        if order.status is not OrderStatus.open and order.business_date == business_date
    ]


RECENT_BILL_DAYS = 7
"""TM-1844 (proposed): how many business days of closed bills a snapshot sends (today and the 6
before), so a waiter finds a regular's last order. The tablet keeps the same days
(`CLOSED_BILL_DAYS` in `apply.ts`)."""


def orders_of_recent_days(orders: Iterable[Order], business_date: dt.date) -> list[Order]:
    """What a snapshot sends as `shift_orders` since TM-1844 (proposed): every order
    that is no longer open of the last `RECENT_BILL_DAYS` business days up to `business_date`
    (the location's business today, its cutoff applied), the way `orders_of_business_day` sends
    today's. The tablet lists them as "Cuentas cerradas"."""
    first = business_date - dt.timedelta(days=RECENT_BILL_DAYS - 1)
    return [
        order
        for order in orders
        if order.status is not OrderStatus.open and first <= order.business_date <= business_date
    ]


def payment_shifts(
    orders: Iterable[Order], shifts: Iterable[Shift], *, closed_weekdays: Collection[int] = ()
) -> list[Shift]:
    """What a snapshot sends as `payment_shifts` (since v0.10, #380): the shifts among
    `shifts` (the location's) that are not open and that a payment of `orders` names, by id.
    With them a device
    that starts in the middle of a shift knows every shift its orders were paid into, so its
    own report lists no false stray and decides each sale as the server does. Since v0.14
    (#408) also the shift that is a payment's drawer (`drawer_of`) when it is not open: a
    later-opened shift of the register that has since closed is neither in `open_shifts` nor
    named by any payment, and without it a tablet would pick an earlier-opened open shift.
    `closed_weekdays` are the location's (`drawer_of`, #410). (#1489's shift of another register
    that paid back a waiter's cash at the table is no longer sent: since #1824 no register pays
    back cash it did not receive.)"""
    held = list(shifts)
    known = {s.id: s for s in held}
    wanted: set[UUID] = set()
    for order in orders:
        for payment in order.payments:
            wanted.add(payment.shift_id)
            wanted.add(_drawer(payment, known, closed_weekdays))
    return sorted(
        (s for s in held if s.id in wanted and s.status is not ShiftStatus.open),
        key=lambda s: s.id,
    )


def left_owed(shift: Shift, cash_movements: Iterable[CashMovement]) -> bool:
    """#1496 (proposed): some of the cash the close of `shift` left with a waiter
    (`ShiftClose.hand_ins_left`) is not received yet: her amount there is above what the receipts
    among `cash_movements` that name the shift received (`received_after_close`) and (#1502) what
    a manager wrote off of it (`written_off_after_close`). #1521: her amount as the corte reads
    it now, with other open shifts' receipts of her cash there (`left_cash.left_by_close`)."""
    if shift.close is None or not shift.close.hand_ins_left:
        return False
    moves = list(cash_movements)
    got = received_after_close(shift.id, moves)
    off = written_off_after_close(shift.id, moves)
    left = left_by_close(shift, moves)
    return any(amount > got.get(who, 0) + off.get(who, 0) for who, amount in left.items())


def left_shifts(
    shifts: Iterable[Shift], cash_movements: Iterable[CashMovement], *, now: dt.datetime
) -> list[Shift]:
    """What a snapshot sends as `left_shifts` (since v0.94.0, #1487, proposed): the closed
    shifts among `shifts` (the location's) whose close left a waiter's cash with her
    (`ShiftClose.hand_ins_left`) and that closed at most `LEFT_SHIFTS_DAYS` days before `now`
    (the server's clock), by id; since v0.95.0 (#1496) also an older one whose cash is not all
    received yet (`left_owed`, with the location's receipts and their corrections in
    `cash_movements`), at most `LEFT_SHIFTS_OWED_MAX` of those, the latest closed first. A device
    keeps a closed shift as long, so after a snapshot it still shows what a later shift has to
    receive (with the receipts that name them)."""
    reach = dt.timedelta(days=LEFT_SHIFTS_DAYS)
    moves = list(cash_movements)
    left = [
        s
        for s in shifts
        if s.status is ShiftStatus.closed and s.close is not None and s.close.hand_ins_left
    ]
    recent = [s for s in left if s.close is not None and now - s.close.at <= reach]
    seen = {s.id for s in recent}
    older = [s for s in left if s.id not in seen and left_owed(s, moves)]
    older.sort(key=lambda s: s.id)
    older.sort(key=lambda s: s.close.at if s.close is not None else now, reverse=True)
    return sorted([*recent, *older[:LEFT_SHIFTS_OWED_MAX]], key=lambda s: s.id)


def left_receipts(
    cash_movements: Iterable[CashMovement], left: Iterable[Shift]
) -> list[CashMovement]:
    """#1487: the receipts that name one of the `left` shifts (`from_shift_id`), and the
    corrections of those receipts (in the receiving shift, naming no closed shift), which a
    snapshot sends with them in `cash_movements`: without a correction, a device that downloads
    one after the receiving shift closed would read the receipt's whole amount as received."""
    ids = {s.id for s in left}
    moves = list(cash_movements)
    receipts = {m.id for m in moves if m.from_shift_id is not None and m.from_shift_id in ids}
    return [m for m in moves if m.id in receipts or m.corrects_id in receipts]
