"""The cash of a shift, from the documents (money rule 14).

A shift does not hold its own payments: they are on the orders, each with its `shift_id`. So
the cash a drawer should have is worked out from three kinds of documents: the shift, every
order with a payment for it, and its cash movements. That is exactly what a snapshot carries
for an open shift (`open_orders`, `shift_orders`, `cash_movements`), so a device that starts in
the middle of a shift gets the same number as the server.
"""

import datetime as dt
from collections.abc import Collection, Iterable
from typing import Final
from uuid import UUID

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
from tamal_pos_core.copy_of import CarriedInCorte
from tamal_pos_core.voided_qty import voided_gross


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
    named = known.get(payment.shift_id)
    when = payment.created_at
    if named is None or named.close is None or when <= named.close.at:
        return payment.shift_id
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


def at_table(payment: Payment) -> bool:
    """#1449 (proposed): cash a waiter took at the table and has not handed over: it is in no
    drawer count until the cashier receives it (`received_from`, a `cash_in` that names her)."""
    return payment.method is PaymentMethod.cash and payment.at_table


def received_from(shift_id: UUID, cash_movements: Iterable[CashMovement]) -> dict[UUID, int]:
    """#1449 (proposed): what the shift's cashier received from each waiter: her `cash_in`
    movements that name the person (`from_staff_id`) plus the corrections that point at them
    (a correction's amount is its signed effect). Already in `expected_cash_of`, as any
    movement is. Below 0 never: a correction cannot take back more than was received."""
    movements = [m for m in cash_movements if m.shift_id == shift_id]
    fixes: dict[UUID, int] = {}
    for m in movements:
        if m.kind is CashMovementKind.correction and m.corrects_id is not None:
            fixes[m.corrects_id] = fixes.get(m.corrects_id, 0) + m.amount
    got: dict[UUID, int] = {}
    for m in movements:
        if m.kind is CashMovementKind.cash_in and m.from_staff_id is not None:
            got[m.from_staff_id] = got.get(m.from_staff_id, 0) + m.amount + fixes.get(m.id, 0)
    return {who: max(0, amount) for who, amount in got.items()}


def collected_at_table(payments: Iterable[Payment]) -> dict[UUID, int]:
    """#1449: the cash and tips each person took at the table in `payments` (the shift's counted
    payments: a refunded one is gone)."""
    # TODO: #1485 a refund before "Recibir" that the cashier paid from the drawer reads as hers
    taken: dict[UUID, int] = {}
    for pay in payments:
        if at_table(pay):
            taken[pay.created_by] = taken.get(pay.created_by, 0) + pay.amount + pay.tip
    return taken


def received_excess(
    shift_id: UUID, payments: Iterable[Payment], cash_movements: Iterable[CashMovement]
) -> int:
    """#1449: what the cashier received from a person above what she took at the table (live):
    she took it back, as when a payment is refunded after "Recibir". That cash left the drawer
    with the refund, so it is not in the expected cash (as a refunded plain cash payment is
    not).
    # TODO: #1475 a receipt names no payments: a refund after it, with a newer payment of hers
    # still held, is read as that newer one being the refunded cash (a false shortage and a
    # hidden debt of the difference)."""
    taken = collected_at_table(payments)
    return sum(
        max(0, got - taken.get(who, 0))
        for who, got in received_from(shift_id, cash_movements).items()
    )


def expected_cash_of(
    shift: Shift,
    orders: Iterable[Order],
    cash_movements: Iterable[CashMovement],
    *,
    shifts: Iterable[Shift],
    closed_weekdays: Collection[int] = (),
) -> int:
    """What should be in the drawer: the opening float, plus the counted cash payments
    (amount and tip; `counted_payments_of`, so with the cash taken into an earlier shift of
    the register after its close while this one was open), plus what came in, minus what went
    out and what was withdrawn, plus the signed effect of the corrections. Orders and
    movements of other shifts are ignored."""
    counted = counted_payments_of(shift, orders, shifts=shifts, closed_weekdays=closed_weekdays)
    cash = sum(
        payment.amount + payment.tip
        for payment in counted
        if payment.method is PaymentMethod.cash and not at_table(payment)
    )
    by_kind = dict.fromkeys(CashMovementKind, 0)
    movements = [m for m in cash_movements if m.shift_id == shift.id]
    for movement in movements:
        by_kind[movement.kind] += movement.amount
    return expected_cash(
        standing_float(shift),
        cash,
        by_kind[CashMovementKind.cash_in] - received_excess(shift.id, counted, movements),
        by_kind[CashMovementKind.cash_out],
        by_kind[CashMovementKind.withdrawal],
        corrections=by_kind[CashMovementKind.correction],
    )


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
    `closed_weekdays` are the location's (`drawer_of`, #410)."""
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


def kitchen_voids(orders: Iterable[Order]) -> tuple[int, int]:
    """The voids a report counts, and the gross they took off: lines that were voided after
    a station received them. A line taken back before it was sent, and a line another line
    replaced, are corrections of a ticket nobody cooked, not voids."""
    # A void of some of a line's units is worth those units, not the line (#1309). A take-off a
    # join carried to another copy of the dish counts once, on its own bill (#1444).
    count = 0
    amount = 0
    listed = list(orders)
    carried = CarriedInCorte({order.id: order for order in listed})
    for order in listed:
        for line in order.lines:
            if (
                line.void is not None
                and line.sent_at is not None
                and not carried.carried(order, line)
            ):
                count += 1
                amount += voided_gross(order.lines, line)
    return count, amount
