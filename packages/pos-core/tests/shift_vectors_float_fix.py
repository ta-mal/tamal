"""TM-2258 ("fondo-corregir"): the shared corte cases of a corrected opening float (see
`build_shift_vectors.py`), so the tablet's corte sums from the float that stands and names who
made the correction and who allowed it, as the server's does (review of TM-2258: the tablet left
the allowing manager out)."""

from typing import Any
from uuid import UUID

from pos_documents import CASHIER, DEVICE0, MANAGER, PROOF_KEYS, WAITER, at, shift, shift_close, uid

from tamal_contracts import pin
from tamal_contracts import pos as p

S1 = uid(8, 1)
TYPED, RIGHT = 5000, 50000
"""Ana opened her drawer typing $50.00: she meant $500.00."""
REASON = "Error de captura"


def _fix(n: int, by: UUID, t: float = 120, **fields: Any) -> p.FloatCorrection:
    return p.FloatCorrection(
        id=UUID(int=7_000 + n), at=at(t), by=by, opening_float=RIGHT, reason=REASON, **fields
    )


def _allowed(n: int, by: UUID, approver: UUID) -> p.FloatCorrection:
    """A correction by `by` that `approver` allowed with their PIN on device 0."""
    made = _fix(n, by)
    message = pin.float_correction_authorization_message(
        approver,
        DEVICE0,
        S1,
        made.at,
        correction_id=made.id,
        by=made.by,
        opening_float=made.opening_float,
        reason=made.reason,
    )
    proof = pin.prove(PROOF_KEYS[approver], message)
    return made.model_copy(update={"authorized_by": approver, "authorization_proof": proof})


def _closed(fix: p.FloatCorrection, summed_from: int) -> p.Shift:
    close = shift_close(600, RIGHT).model_copy(update={"opening_float": summed_from})
    return shift(1, t=600, opening_float=TYPED, close=close, float_corrections=[fix])


def float_fixes() -> list[tuple[Any, ...]]:
    """A manager's correction that stands; a cashier's a manager allowed (its flags empty, as the
    server stored it); a waiter's alone, flagged, that does not stand; a manager's dated after
    the close, that does not stand either (review round 2)."""
    by_manager = _closed(_fix(1, MANAGER), RIGHT)
    allowed = _closed(_allowed(2, CASHIER, MANAGER), RIGHT)
    flagged = _closed(_fix(3, WAITER, flags=[p.SyncFlag.permission_missing]), TYPED)
    after_close = _closed(_fix(4, MANAGER, t=650), TYPED)  # the close is at 600
    return [
        (
            "float_fix_by_a_manager",
            "A manager corrected the mistyped opening float: the corte sums from the corrected "
            "float, names the correction and the float as opened, and names the manager.",
            S1, [by_manager], [], [], [],
        ),
        (
            "float_fix_allowed_by_a_manager",
            "A cashier corrected the float with a manager's PIN: the corte names the cashier and "
            "the manager who allowed it.",
            S1, [allowed], [], [], [],
        ),
        (
            "float_fix_flagged",
            "A waiter's correction alone is stored flagged and does not stand: the corte sums "
            "from the float as opened, names no correction, and does not name the waiter.",
            S1, [flagged], [], [], [],
        ),
        (
            "float_fix_after_the_close",
            "A manager's correction dated after the close, with no flags of its own, does not "
            "stand (the count was signed; the office clears the float): the corte sums from the "
            "float as opened, names no correction, and does not name the manager.",
            S1, [after_close], [], [], [],
        ),
    ]  # fmt: skip
