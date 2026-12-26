"""A waiter's cash at the table (#1449, #1475, #1485, proposed): what she still has to hand over
in a shift, and what of it left the drawer again.

Cash a waiter takes at the table (`Payment.at_table`) is in no drawer count until the shift's
cashier receives it: a `cash_in` that names her (`from_staff_id`). Since v0.93.0 a receipt names
the payments it receives (`covers_payment_ids`), so a refund after it reads right:

- a covered payment that is reversed later was paid back from the drawer (the receipt put its
  cash there), so it comes out of the expected cash;
- a payment no receipt covers is still hers, and so is one reversed on the register of the
  shift before any receipt (#1485: the drawer paid that refund, she still has what she took);
  one another register's open shift paid back is still hers too, and out of that drawer, covered
  or not (#1489, `refund_drawer`); one reversed anywhere else she paid back herself, so it is gone;
- what receipts received below the payments they cover is still hers (a correction lowered one).

A receipt from before v0.93.0 names no payments (`covers_payment_ids` null): it is counted by its
amount against what she still has, as #1449 did, and what it received above that left the
drawer with a refund. Pure: the server's corte and the tablet's work it out alike.
"""

from collections.abc import Collection, Iterable
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import (
    CashMovement,
    CashMovementKind,
    Payment,
    PaymentMethod,
    Shift,
    SyncFlag,
)


def at_table(payment: Payment) -> bool:
    """#1449 (proposed): cash a waiter took at the table and has not handed over: it is in no
    drawer count until the cashier receives it (`received_from`, a `cash_in` that names her)."""
    return payment.method is PaymentMethod.cash and payment.at_table


def _fixes(movements: Iterable[CashMovement]) -> dict[UUID, int]:
    fixes: dict[UUID, int] = {}
    for m in movements:
        if m.kind is CashMovementKind.correction and m.corrects_id is not None:
            fixes[m.corrects_id] = fixes.get(m.corrects_id, 0) + m.amount
    return fixes


def _receipts(shift_id: UUID, cash_movements: Iterable[CashMovement]) -> list[CashMovement]:
    """The shift's receipts of its waiters' cash. #1487: one that receives what a closed shift
    left with her (`from_shift_id`) is plain cash-in here, no receipt of this shift's cash."""
    return [
        m
        for m in cash_movements
        if m.shift_id == shift_id
        and m.kind is CashMovementKind.cash_in
        and m.from_staff_id is not None
        and m.from_shift_id is None
    ]


def is_cross_receipt(m: CashMovement) -> bool:
    """#1511 (proposed, "cualquier-turno"): a receipt in one open shift of a waiter's cash she
    took at the table in another open shift of the location (`from_shift_id` with
    `covers_payment_ids`). Plain cash-in where it is; in the named shift the payments it covers
    are hers to hand over no more. Never a receipt of a closed shift's left cash."""
    return (
        m.kind is CashMovementKind.cash_in
        and m.from_staff_id is not None
        and m.from_shift_id is not None
        and m.covers_payment_ids is not None
    )


def is_left_receipt(m: CashMovement) -> bool:
    """#1487: a receipt of the cash a closed shift's close left with a waiter (names no payment).
    A manager's (`pos.reopen`), and so is a correction of one (#1527)."""
    return (
        m.kind is CashMovementKind.cash_in
        and m.from_shift_id is not None
        and not (is_cross_receipt(m))
    )


def received_after_close(shift_id: UUID, cash_movements: Iterable[CashMovement]) -> dict[UUID, int]:
    """#1487 (proposed): what later shifts received from each waiter of the cash this shift's
    close left with her: the `cash_in` movements of any shift that name this one
    (`from_shift_id`) plus the corrections that point at them, never below 0 per person. In the
    later drawer's expected cash (it is its movement), never in this one's. #1511: a receipt of
    the cash while the shift was open (`is_cross_receipt`) is no such receipt. #1527: a correction
    of such a receipt is a manager's too; a receipt or a correction the server flagged as not known
    to be a manager's (`left_stands`) receives nothing here while the flag stands, as a held
    write-off writes off nothing (it stays in its own drawer's count, for a manager to look at)."""
    listed = list(cash_movements)
    fixes = _fixes(m for m in listed if left_stands(m))
    got: dict[UUID, int] = {}
    for m in listed:
        if (
            is_left_receipt(m)
            and left_stands(m)
            and m.from_shift_id == shift_id
            and m.from_staff_id is not None
        ):
            got[m.from_staff_id] = got.get(m.from_staff_id, 0) + m.amount + fixes.get(m.id, 0)
    return {who: max(0, amount) for who, amount in got.items()}


WRITE_OFF_HELD_BY = frozenset(
    {SyncFlag.permission_missing, SyncFlag.identity_unverified, SyncFlag.unknown_staff}
)
"""#1502 (security review): a write-off the server flagged with one of these is not known to be a
manager's: it is stored, and writes off nothing (the cash stays owed) while the flag stands."""


CROSS_HELD_BY = WRITE_OFF_HELD_BY
"""#1511 (security review): a receipt of another shift's cash (`is_cross_receipt`) the server
flagged with one of these (made without the permission, by an unknown person, unverified, or
naming a shift it holds closed without a manager) still puts its cash in its own drawer, but
receives nothing in the shift it names while the flag stands: the cash stays owed there."""


def cross_stands(movement: CashMovement) -> bool:
    """#1511, #1524: a receipt of another open shift's cash (`is_cross_receipt`), or a correction,
    that counts in the shift it names: none of `CROSS_HELD_BY` on it."""
    return CROSS_HELD_BY.isdisjoint(movement.flags)


def left_stands(movement: CashMovement) -> bool:
    """#1527 (proposed): a receipt of a closed shift's left cash (`is_left_receipt`), or a
    correction of one, that counts in the closed shift it names: none of `WRITE_OFF_HELD_BY` on
    it. One held still counts in its own drawer."""
    return WRITE_OFF_HELD_BY.isdisjoint(movement.flags)


def write_off_stands(movement: CashMovement) -> bool:
    """#1502: a `write_off` that writes off what it says: none of `WRITE_OFF_HELD_BY` on it."""
    return movement.kind is CashMovementKind.write_off and WRITE_OFF_HELD_BY.isdisjoint(
        movement.flags
    )


def written_off_after_close(
    shift_id: UUID, cash_movements: Iterable[CashMovement]
) -> dict[UUID, int]:
    """#1502 (proposed): what managers wrote off of the cash this shift's close left with each
    waiter: the standing `write_off` movements of any shift that name this one (`from_shift_id`,
    `write_off_stands`). A write-off is never corrected: a correction that points at one counts
    for nothing here (the app writes none). In no drawer."""
    got: dict[UUID, int] = {}
    for m in cash_movements:
        if write_off_stands(m) and m.from_shift_id == shift_id and m.from_staff_id is not None:
            got[m.from_staff_id] = got.get(m.from_staff_id, 0) + m.amount
    return got


def left_received_of(cash_movements: Iterable[CashMovement]) -> dict[tuple[UUID, UUID], int]:
    """#1496 (proposed): by (closed shift, waiter), what these receipts of a closed shift's cash
    received (`from_shift_id`, `from_staff_id`), the corrections among `cash_movements` that point
    at them applied, never below 0 (`received_after_close`, for every closed shift at once):
    `PushContext.left_received`. #1502: a standing write-off of it counts too
    (`written_off_after_close`: no correction applied, never a held one), so cash received and
    written off is accounted for twice. #1511: an open shift's receipt (`is_cross_receipt`) is
    none of these. #1527: nor is a held receipt or correction (`left_stands`), as
    `received_after_close` reads them, so a manager's redo of a held receipt is no second one."""
    listed = list(cash_movements)
    fixes = _fixes(m for m in listed if left_stands(m))
    got: dict[tuple[UUID, UUID], int] = {}
    off: dict[tuple[UUID, UUID], int] = {}
    for m in listed:
        if m.from_shift_id is None or m.from_staff_id is None:
            continue
        pair = (m.from_shift_id, m.from_staff_id)
        if is_left_receipt(m) and left_stands(m):
            got[pair] = got.get(pair, 0) + m.amount + fixes.get(m.id, 0)
        elif write_off_stands(m):
            off[pair] = off.get(pair, 0) + m.amount
    return {
        pair: max(0, got.get(pair, 0)) + off.get(pair, 0) for pair in sorted({*got, *off}, key=str)
    }


def covered_payments_of(cash_movements: Iterable[CashMovement]) -> dict[UUID, UUID]:
    """#1511 (proposed): by payment id, the receipt that covers it (`covers_payment_ids` of a
    `cash_in`), the earliest by (`created_at`, id) when several do: `PushContext.covered_payments`,
    as the real API's `app.pos_push_covered` reads it. #1524: never a receipt of another shift's
    cash held as not a cashier's (`cross_stands`): it receives nothing there, so a manager's redo
    of it is no second receipt. The shift's own receipt covers what it names, flagged or not.
    #1576: a payout of a waiter's card tips (`tip_payout`) names payments too, so a second payout
    of the same tip is flagged as a receipt would be; never one held as not a cashier's
    (`cross_stands`, security review: it pays nothing, so the cashier's own payout after it is no
    second one)."""
    got: dict[UUID, UUID] = {}
    receipts = [
        m
        for m in cash_movements
        if (m.kind is CashMovementKind.cash_in and (cross_stands(m) or not is_cross_receipt(m)))
        or (m.kind is CashMovementKind.tip_payout and cross_stands(m))
    ]
    for m in sorted(receipts, key=lambda m: (m.created_at, str(m.id))):
        for i in m.covers_payment_ids or ():
            got.setdefault(i, m.id)
    return got


def received_from(shift_id: UUID, cash_movements: Iterable[CashMovement]) -> dict[UUID, int]:
    """#1449 (proposed): what the shift's cashier received from each waiter: her `cash_in`
    movements that name the person (`from_staff_id`) plus the corrections that point at them
    (a correction's amount is its signed effect). Already in `expected_cash_of`, as any
    movement is. Below 0 never: a correction cannot take back more than was received."""
    movements = [m for m in cash_movements if m.shift_id == shift_id]
    fixes = _fixes(movements)
    got: dict[UUID, int] = {}
    for m in _receipts(shift_id, movements):
        who = m.from_staff_id
        assert who is not None  # `_receipts` keeps only those
        got[who] = got.get(who, 0) + m.amount + fixes.get(m.id, 0)
    return {who: max(0, amount) for who, amount in got.items()}


@dataclass(frozen=True, slots=True)
class WaiterCash:
    """One person's cash at the table in a shift."""

    collected: int
    """Cash she took at the table for sales, in the shift's money (live, or counted by a close);
    #1576: her cash tips left out (`hand_in_worth`)."""
    received: int
    """What the cashier received from her (`received_from`)."""
    pending: int
    """What she still has to hand over (never below 0)."""
    uncovered: tuple[UUID, ...]
    """Her payments in `pending` that no receipt names yet: what a "Recibir" covers."""
    legacy: bool
    """A receipt from before v0.93.0 received from her in this shift: a new one names no
    payments either, so both are counted by their amounts."""
    elsewhere: int = 0
    """#1522: what other open shifts' drawers received of her cash here (never below 0): in
    their counts, already out of `pending` (`HandIn.received_elsewhere`)."""
    open_payments: tuple[tuple[UUID, int], ...] = ()
    """#1521: her payments here the shift's own receipts do not cover, each with what it is
    worth (above 0), by id as text: those in `uncovered` and those other drawers received. A
    close lists them (`HandInLeft.payments`, `left_cash.hand_in_left`)."""
    short: int = 0
    """#1521: what the shift's own receipts received below the payments they cover (0 or more)."""
    spare: int = 0
    """#1521: what they received above them that may make up another drawer's shortfall."""


@dataclass(frozen=True, slots=True)
class TableCash:
    by_person: dict[UUID, WaiterCash]
    taken_back: int
    """What left the drawer again (0 or more): refunds of waiters' cash the drawer paid, and
    what receipts from before v0.93.0 received above what she still had."""


def hand_in_worth(pay: Payment) -> int:
    """#1576 (proposed, recommended default "propina-tuya"): what a waiter's cash at the table is
    worth to the drawer: the cash for the sale (`amount`). Her cash tip (`tip`) is hers to keep,
    so it is never handed over, received, taken back by a refund the drawer paid, or left with
    her by a close. Before v0.115.0 it was `amount + tip`."""
    return pay.amount


def table_cash(
    shift: Shift,
    in_money: Iterable[Payment],
    reversed_out: Iterable[Payment],
    cash_movements: Iterable[CashMovement],
    paid_elsewhere: Collection[UUID] = (),
) -> TableCash:
    """Each person's cash at the table in `shift`, and what left its drawer again. `in_money` are
    the shift's counted payments (`counted_payments_of`); `reversed_out` the payments whose
    drawer is the shift that were reversed out of its money (`reversed_out_of`). Only cash
    marked at the table counts; ids a receipt names that are not her cash here count for
    nothing. #1489: `paid_elsewhere` are the ids of `reversed_out` another register's open shift
    paid back (`refund_drawer.refund_shift`): still hers, never out of this drawer. People sort
    by id as text, so any order of documents ends the same."""
    live: dict[UUID, dict[UUID, int]] = {}
    for pay in in_money:
        if at_table(pay):
            live.setdefault(pay.created_by, {})[pay.id] = hand_in_worth(pay)
    out: dict[UUID, dict[UUID, Payment]] = {}
    for pay in reversed_out:
        if at_table(pay) and pay.reversal is not None:
            out.setdefault(pay.created_by, {})[pay.id] = pay
    listed = list(cash_movements)
    movements = [m for m in listed if m.shift_id == shift.id]
    fixes = _fixes(movements)
    by_receipt: dict[UUID, list[CashMovement]] = {}
    for m in _receipts(shift.id, movements):
        assert m.from_staff_id is not None
        by_receipt.setdefault(m.from_staff_id, []).append(m)
    # #1511: what other open shifts' drawers received of her cash here, with their corrections
    # (in the receiving shift); one the server flagged as not a cashier's receives nothing here,
    # and (#1524) a correction so flagged changes nothing here (it stays in its own drawer)
    # TODO: #1529 count only a correction in its receipt's shift, as `left_cash.left_pending` and
    # the snapshot do, and (new everywhere) a receipt's corrected total no lower than 0
    away_fixes = _fixes(m for m in listed if cross_stands(m))
    by_away: dict[UUID, list[CashMovement]] = {}
    for m in listed:
        if (
            is_cross_receipt(m)
            and m.from_shift_id == shift.id
            and m.shift_id != shift.id
            and cross_stands(m)
        ):
            assert m.from_staff_id is not None
            by_away.setdefault(m.from_staff_id, []).append(m)
    got = received_from(shift.id, movements)
    people = sorted({*live, *out, *by_receipt}, key=str)
    rows: dict[UUID, WaiterCash] = {}
    taken_back = 0
    for who in people:
        mine, gone = live.get(who, {}), out.get(who, {})
        receipts = by_receipt.get(who, [])
        covered = {i for r in receipts for i in (r.covers_payment_ids or ())}
        covered &= {*mine, *gone}

        def from_drawer(pay: Payment, covered: set[UUID] = covered) -> bool:
            # reversed on the register by someone else (the cashier): the refund was the
            # drawer's. One she reverses herself (a "Deshacer cobro", or she is signed in there)
            # she gave back from her hand. Both facts are the server's or the register's: the
            # device is stamped by the server, and the payment's own device is never asked.
            # TODO: #1490 a covered refund is the drawer's only up to what its receipts took in
            back = pay.reversal
            if pay.id in covered:
                return True
            on_register = back is not None and back.device_id == shift.device_id
            return on_register and back is not None and back.by != pay.created_by

        # #1489: one another register's open shift paid back is still hers (or received here),
        # and out of that drawer, not this one, covered or not
        refunded = {
            i: hand_in_worth(p) for i, p in gone.items() if i in paid_elsewhere or from_drawer(p)
        }
        taken_back += sum(v for i, v in refunded.items() if i not in paid_elsewhere)
        # #1511: handed over in another open shift's drawer: hers no more. A payment this
        # shift's own receipt covers too is read as that receipt says (`duplicate_hand_in`).
        aways = by_away.get(who, [])
        away = {i for r in aways for i in (r.covers_payment_ids or ())} & {*mine, *gone}
        away -= covered
        held = {i: v for i, v in mine.items() if i not in covered and i not in away}
        held |= {i: v for i, v in refunded.items() if i not in covered and i not in away}
        # #1522: what other drawers received of it, as the corte says (`WaiterCash.elsewhere`)
        away_named = sum(r.amount + away_fixes.get(r.id, 0) for r in aways)
        away_worth = sum(mine.get(i, 0) + refunded.get(i, 0) for i in away)
        base = sum(held.values())
        named = sum(
            r.amount + fixes.get(r.id, 0) for r in receipts if r.covers_payment_ids is not None
        )
        worth = sum(mine.get(i, 0) + refunded.get(i, 0) for i in covered)
        short = max(0, worth - named)
        # #1511: what other drawers' receipts fell short of what they cover is still hers, and
        # what they received above it makes up `short`; a receipt here above what it covers
        # first makes up their shortfall (her cash received here after all); only a receipt that
        # names none but her payments here does (security review: one naming a payment the server
        # stored as plain drawer cash would count that cash twice)
        away_gap = away_worth - away_named
        clean = [
            r
            for r in receipts
            if r.covers_payment_ids is not None
            and all(i in mine or i in refunded for i in r.covers_payment_ids)
        ]
        clean_ids = {i for r in clean for i in r.covers_payment_ids or ()}
        clean_over = sum(r.amount + fixes.get(r.id, 0) for r in clean) - sum(
            mine.get(i, 0) + refunded.get(i, 0) for i in clean_ids
        )
        # TODO: #1526 an own receipt's excess after a later clearing makes up the gap
        spare = min(max(0, named - worth), max(0, clean_over))
        fill = min(spare, max(0, away_gap))
        # received above what it covers (a payment the server stored as plain drawer cash,
        # `table_cash_cleared`): the drawer holds that cash once, as #1449 took it back
        taken_back += max(0, named - worth) - fill
        # Receipts from before v0.93.0 next to ones that name payments are not read together
        # right; a tablet never writes that mix (`WaiterCash.legacy`), and only the shift's own
        # register receives its waiters' cash.
        old = max(
            0, sum(r.amount + fixes.get(r.id, 0) for r in receipts if r.covers_payment_ids is None)
        )
        used = min(old, base)
        taken_back += old - used
        rows[who] = WaiterCash(
            collected=sum(mine.values()),
            received=got.get(who, 0),
            pending=base - used + max(0, short + away_gap - fill),
            uncovered=tuple(sorted(held, key=str)),
            legacy=any(r.covers_payment_ids is None for r in receipts),
            elsewhere=max(0, away_named),
            # #1521: what a close records, so a later receipt elsewhere is read as this corte
            open_payments=tuple(
                (i, v)
                for i in sorted({*mine, *gone} - covered, key=str)
                if (v := mine.get(i, 0) + refunded.get(i, 0)) > 0
            ),
            short=short,
            spare=spare,
        )
    return TableCash(by_person=rows, taken_back=taken_back)
