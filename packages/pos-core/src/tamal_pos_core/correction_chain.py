"""Which corrections count in a drawer, and which the server flags as corrections of a payout.

#1758 (proposed, recommended default "pago-sin-corregir"): a tip payout is never corrected (the
tablet never offers it). #1760 (proposed, recommended default "corrige-su-cajon"): a correction
counts in its drawer's expected cash only when, through its chain of corrections, it corrects a
movement of that drawer that is not a tip payout. The tablet writes a correction in its
movement's own shift (`correctMovement`), so one whose chain leaves the drawer (a movement of
another drawer, one not held yet, never sent or refused) or loops is not a tablet's: it counts
nowhere. Read from the drawer's own movements alone, so any order of arrival on any number of
devices ends with the same drawer, on the server and every tablet (shared vectors
`packages/pos-core/tests/vectors/uncounted_corrections.json`). Pure.
"""

from collections.abc import Callable, Iterable
from typing import Literal
from uuid import UUID

from tamal_contracts.pos import CashMovement, CashMovementKind, SyncFlag

type Uncounted = Literal["payout", "elsewhere"]
"""Why a correction does not count: it reaches a tip payout (or the server marked it
`tip_amount_mismatch`), or its chain leaves the drawer or loops."""

type Held = Callable[[UUID], CashMovement | None]
"""A movement the server holds, by id (None: it does not)."""


def _marked(movement: CashMovement) -> bool:
    return SyncFlag.tip_amount_mismatch in (movement.flags or ())


def uncounted_corrections(cash_movements: Iterable[CashMovement]) -> dict[UUID, Uncounted]:
    """The corrections among `cash_movements` (one drawer's own, as every corte and tablet holds
    them) that do not count in that drawer, and why: "payout" when the chain reaches a tip payout
    among them or a correction the server marked `tip_amount_mismatch` (it held the payout, in
    whatever shift: `corrects_a_payout`); "elsewhere" when it reaches a movement not among them,
    or loops. Every other correction counts, as its signed effect. Linear: each correction is
    walked once. The app's `uncountedCorrections`; the paper corte's `uncountedCorrections`."""
    by_id = {m.id: m for m in cash_movements}
    known: dict[UUID, Uncounted | None] = {}
    for start in by_id.values():
        path: list[UUID] = []
        on_path: set[UUID] = set()
        at: CashMovement | None = start
        answer: Uncounted | None = None
        while at is not None and at.kind is CashMovementKind.correction:
            if at.id in known:
                answer = known[at.id]
                break
            if at.id in on_path:  # a loop of forged corrections corrects nothing
                answer = "elsewhere"
                break
            path.append(at.id)
            on_path.add(at.id)
            if _marked(at):
                answer = "payout"
                break
            aim = at.corrects_id
            at = by_id.get(aim) if aim is not None else None
            if at is None:  # not in this drawer: another drawer's, not here yet, or never
                answer = "elsewhere"
            elif at.kind is CashMovementKind.tip_payout:
                answer = "payout"
                break
        known.update(dict.fromkeys(path, answer))
    return {i: why for i, why in known.items() if why is not None}


def chain_fixes(
    cash_movements: Iterable[CashMovement],
    stands: Callable[[CashMovement], bool] = lambda _m: True,
) -> dict[UUID, int]:
    """#1824 (security review round 4): by movement id, the signed sum of the corrections among
    `cash_movements` (one drawer's own) that count in that drawer (not `uncounted_corrections`)
    and `stands`, each put on the movement its chain of corrections ends at, as the drawer's
    expected cash counts them: a correction of a correction changes the movement at the chain's
    end, not the correction it names."""
    listed = list(cash_movements)
    by_id = {m.id: m for m in listed}
    skip = uncounted_corrections(listed)
    fixes: dict[UUID, int] = {}
    for m in listed:
        if m.kind is not CashMovementKind.correction or m.id in skip or not stands(m):
            continue
        at, seen = m, {m.id}
        while at.kind is CashMovementKind.correction and at.corrects_id is not None:
            nxt = by_id.get(at.corrects_id)
            if nxt is None or nxt.id in seen:  # never: such a chain is uncounted
                break
            seen.add(nxt.id)
            at = nxt
        if at.kind is not CashMovementKind.correction:
            fixes[at.id] = fixes.get(at.id, 0) + m.amount
    return fixes


def corrects_a_payout(
    movement: CashMovement, target: CashMovement | None, held: Held | None = None
) -> bool:
    """#1758, #1760: a correction whose chain of corrections, as the server holds them when it
    arrives (`target`, then each next one through `held`), reaches a tip payout or a correction
    already marked: flagged `tip_amount_mismatch` (it would change what the payout paid). One
    whose target the server does not hold yet is a manager's (`flags.flags_of_cash_movement`,
    #1524); it counts nowhere either way (`uncounted_corrections`)."""
    # TODO: #1773 mark one that arrived before its payout or a middle link of its chain, and a
    # chain past `push_store.CHAIN_HOPS` (money is not affected: it counts nowhere either way)
    if movement.kind is not CashMovementKind.correction or target is None:
        return False
    if target.id != movement.corrects_id:
        return False
    seen = {movement.id}
    at: CashMovement | None = target
    while at is not None:
        if at.kind is CashMovementKind.tip_payout:
            return True
        if at.kind is not CashMovementKind.correction or at.id in seen:
            return False
        if _marked(at):
            return True
        seen.add(at.id)
        aim = at.corrects_id
        at = held(aim) if held is not None and aim is not None else None
    return False
