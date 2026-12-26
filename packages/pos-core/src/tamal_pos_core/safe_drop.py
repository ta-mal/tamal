"""#1656 (proposed, recommended default "retiro-fuerte", waiter loop r19): cash drops to the safe.

A drop is a `withdrawal` with the reason `SAFE_DROP_REASON` (Caja's "Retiro a caja fuerte"). It
leaves the drawer as any withdrawal (`shifts.expected_cash_of`), so the corte's "Debía haber" and
Caja's "Efectivo en caja ahora" fall by it alike. The corte sums the drops apart from bank
deposits and other cash outs (`ShiftReport.safe_drops`), and on a corte with drops says how far
the drawer is below zero (`ShiftReport.safe_drops_over`): a drop of more than the drawer held is
stored and flagged there, never refused. Both are read from the documents alone, so any order of
arrival ends the same. The tablet's `apps/app/src/local/safeDrop.ts` is the same rule (shared
corte vectors).
"""

from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pos import SAFE_DROP_REASON, CashMovement, CashMovementKind


def is_safe_drop(movement: CashMovement) -> bool:
    """A drop to the safe: a `withdrawal` with the reason `SAFE_DROP_REASON`."""
    return movement.kind is CashMovementKind.withdrawal and movement.reason_code == SAFE_DROP_REASON


def safe_drops_of(shift_id: UUID, cash_movements: Iterable[CashMovement]) -> int:
    """What the drawer of `shift_id` took to the safe: each of its drops, whatever its flags (its
    cash left the drawer as any withdrawal's), less what its corrections gave back (a
    correction's amount is its signed effect on the drawer), never below 0 each; at most
    `MAX_CENTS`."""
    moves = [m for m in cash_movements if m.shift_id == shift_id]
    standing = {m.id: m.amount for m in moves if is_safe_drop(m)}
    for m in moves:
        if m.kind is CashMovementKind.correction and m.corrects_id in standing:
            standing[m.corrects_id] -= m.amount
    return min(MAX_CENTS, sum(max(0, amount) for amount in standing.values()))


def safe_drops_over(safe_drops: int, expected_cash: int) -> int:
    """On a corte with drops, how far `expected_cash` (the drawer's "Debía haber", the drops in
    it) is below 0: more cash left than the drawer held, by a drop or by any other cash out (it
    blames no one movement: the drawer at each drop's instant is not worked out). 0 with no
    drop."""
    return max(0, -expected_cash) if safe_drops > 0 else 0
