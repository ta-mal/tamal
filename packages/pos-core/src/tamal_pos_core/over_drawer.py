"""TM-2278 (proposed, recommended default "salida-aviso", waiter loop r156): a Salida of more than
the drawer held, by Retiro's rule (#1656, `safe_drop`).

A Salida is a `cash_out`. One of more than the drawer held (most often a slipped zero) is stored,
never refused: its cash left. The corte marks it instead (`ShiftReport.over_drawer_cash_outs`):
on a corte whose expected cash is below zero, each Salida of the shift whose amount, less what
its corrections gave back, is at least how far it is below zero, so the drawer would not be
below zero without it. Whatever its flags (its cash left the drawer as any cash out's). Read
from the documents alone, so any order of arrival ends the same. The tablet's
`apps/app/src/local/overDrawer.ts` is the same rule (shared corte vectors).
"""

from collections.abc import Iterable
from uuid import UUID

from tamal_contracts.pos import CashMovement, CashMovementKind


def over_drawer_cash_outs(
    shift_id: UUID, cash_movements: Iterable[CashMovement], expected_cash: int
) -> list[UUID]:
    """The Salidas of `shift_id` the corte marks, by id (their text, in order): none while
    `expected_cash` ("Debía haber") is 0 or more. A correction's amount is its signed effect on
    the drawer, so it is taken off the Salida it corrects, as `safe_drop.safe_drops_of` does."""
    if expected_cash >= 0:
        return []
    moves = [m for m in cash_movements if m.shift_id == shift_id]
    standing = {m.id: m.amount for m in moves if m.kind is CashMovementKind.cash_out}
    # TODO: #2286 follow a chain of corrections, as "Debía haber" does (`uncounted_corrections`)
    for m in moves:
        if m.kind is CashMovementKind.correction and m.corrects_id in standing:
            standing[m.corrects_id] -= m.amount
    below = -expected_cash
    return sorted((i for i, amount in standing.items() if amount >= below), key=str)
