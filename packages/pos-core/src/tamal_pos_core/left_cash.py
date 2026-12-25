"""#1521 (proposed, recommended default "como-el-corte"): what a closed shift's close left with a
waiter, read as the shift's corte would read it now.

A close lists the cash each waiter still held (`ShiftClose.hand_ins_left`), as the closing
tablet's corte said. Another open shift's drawer may have received some of it before the close
(#1511, `is_cross_receipt`) while that tablet had not pulled the receipt yet; or a manager may
correct such a receipt after the close (#1524). Since v0.100.0 the close records, per waiter,
her payments the shift's own receipts did not cover with what each is worth, and what those
receipts fell short of (`short`) or received above (`spare`), so what is left is worked out
again from the standing receipts of other drawers that name the shift, as `table_cash` works out
`pending`: each receipt takes off at most the worth of the payments it covers, what one received
above that makes up only another's shortfall, and a correction that lowers one puts the cash back.
A close from before v0.100.0 (no `payments`) leaves what it says. Pure: the push's
`duplicate_hand_in` (`flags._received_twice`), the snapshot's `left_shifts` SQL, `left_owed` and
the tablet's Caja (`leftHandIns.ts`, its pruning SQL) read it alike.
"""

from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.pos import (
    COVERS_MAX,
    CashMovement,
    CashMovementKind,
    HandInLeft,
    LeftPayment,
    Shift,
)
from tamal_pos_core.table_cash import WaiterCash, _fixes, cross_stands, is_cross_receipt


def hand_in_left(staff_id: UUID, cash: WaiterCash) -> HandInLeft | None:
    """What a close records of one waiter's cash at the table (`table_cash` of the shift as the
    closing device holds it), or None when she holds none. Next to a receipt from before
    v0.93.0, or with more payments than `COVERS_MAX`, it lists no payments: what it says is
    then what is left (the tablet's `closeShift` does the same)."""
    if cash.pending <= 0:
        return None
    if cash.legacy or len(cash.open_payments) > COVERS_MAX:
        return HandInLeft(staff_id=staff_id, amount=cash.pending)
    return HandInLeft(
        staff_id=staff_id,
        amount=cash.pending,
        payments=[LeftPayment(payment_id=i, amount=v) for i, v in cash.open_payments],
        short=cash.short,
        spare=cash.spare,
    )


def left_pending(shift_id: UUID, left: HandInLeft, cash_movements: Iterable[CashMovement]) -> int:
    """What the close of `shift_id` left with the waiter of `left`, read now: her listed payments
    less those standing receipts of another drawer among `cash_movements` cover (#1511, never
    one held: `cross_stands`), plus what those receipts, their standing corrections applied,
    fell short of the payments they cover and what the shift's own receipts fell short of, less
    what the own receipts received above theirs (`table_cash`'s `pending`). Ids that are not
    listed count for nothing. `left.amount` when the close lists no payments.

    A correction counts only in its receipt's shift, as the snapshot sends it (security review).
    Security review: the listed figures never let more be asked than the close said plus what
    standing corrections lowered such receipts by (an honest close: a later receipt only takes
    off, a lowering correction puts back at most what it lowers), and a close that says more
    than its payments and `short` could make (`amount` above them) is read by its `amount`."""
    if left.payments is None:
        return left.amount
    worth = {x.payment_id: x.amount for x in left.payments}
    # TODO: #1529 flag a close whose listed payments are not that waiter's at-table cash in the
    # shift with that worth, and read it by its `amount`
    if left.amount > sum(worth.values()) + left.short:
        return left.amount
    listed = list(cash_movements)
    aways = {
        m.id: m
        for m in listed
        if is_cross_receipt(m)
        and m.from_shift_id == shift_id
        and m.shift_id != shift_id
        and m.from_staff_id == left.staff_id
        and cross_stands(m)
    }
    fixes = [
        m
        for m in listed
        if m.kind is CashMovementKind.correction
        and m.corrects_id in aways
        and m.shift_id == aways[m.corrects_id].shift_id
        and cross_stands(m)
    ]
    fixed = _fixes(fixes)
    lowered = sum(-m.amount for m in fixes if m.amount < 0)
    away = {i for r in aways.values() for i in r.covers_payment_ids or ()} & worth.keys()
    away_worth = sum(worth[i] for i in away)
    # TODO: #1529 a receipt's corrected total no lower than 0 (here, `leftPending`, both SQL)
    gap = away_worth - sum(r.amount + fixed.get(r.id, 0) for r in aways.values())
    fill = min(left.spare, max(0, gap))
    now = sum(worth.values()) - away_worth + max(0, left.short + gap - fill)
    return max(0, min(now, left.amount + lowered))


def left_by_close(shift: Shift, cash_movements: Iterable[CashMovement]) -> dict[UUID, int]:
    """By waiter, what the close of `shift` left with her, read now (`left_pending`); nothing
    for a shift not closed. A receipt of that cash (`from_shift_id` without
    `covers_payment_ids`) above it is `duplicate_hand_in`, and the shift leaves the snapshot's
    `left_shifts` once receipts and write-offs reach it."""
    close = shift.close
    listed = list(cash_movements)
    owed: dict[UUID, int] = {}
    for h in close.hand_ins_left if close is not None else ():
        owed[h.staff_id] = owed.get(h.staff_id, 0) + left_pending(shift.id, h, listed)
    return owed
