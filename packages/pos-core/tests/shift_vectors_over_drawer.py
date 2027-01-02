"""TM-2278 (proposed, "salida-aviso"): the shared corte cases of a Salida of more than the drawer
held (`over_drawer_cash_outs`, see `build_shift_vectors.py`), so the tablet's corte marks the
same Salidas as the server's."""

from typing import Any

from pos_documents import cash, shift, shift_close, uid

from tamal_contracts import pos as p

S1 = uid(8, 1)


def _out(n: int, amount: int, t: float) -> p.CashMovement:
    return cash(n, amount, shift_id=S1, t=t, reason_code="supplier_payment")


def over_drawer() -> list[tuple[Any, ...]]:
    """A Salida typed with a slipped zero, open and closed; a small one beside it; one corrected
    back above zero; one corrected but still below zero."""
    typo = _out(20, 200000, 30)  # 2,000.00 out of a drawer of 1,500.00
    small = _out(21, 5000, 20)
    closed = shift(1, close=shift_close(60, 0), t=60)
    fixed = [typo, cash(22, 191000, shift_id=S1, t=40, kind=p.CashMovementKind.correction,
                        corrects_id=typo.id, reason_code="supplier_payment")]  # fmt: skip
    partly = [typo, cash(23, 40000, shift_id=S1, t=40, kind=p.CashMovementKind.correction,
                         corrects_id=typo.id, reason_code="supplier_payment")]  # fmt: skip
    return [
        (
            "over_drawer_cash_out_open",
            "A Salida of more than the drawer held is kept; the corte marks it, and not the "
            "small Salida beside it (TM-2278).",
            S1, [shift(1)], [], [small, typo], [],
        ),
        (
            "over_drawer_cash_out_closed",
            "The same Salida on a closed corte, read against the cash it was counted against "
            "(TM-2278).",
            S1, [closed], [], [small, typo], [],
        ),
        (
            "over_drawer_cash_out_corrected",
            "Corrected back above zero: nothing is marked (TM-2278).",
            S1, [shift(1)], [], fixed, [],
        ),
        (
            "over_drawer_cash_out_partly_corrected",
            "Corrected, still below zero by less than what is left of it: still marked "
            "(TM-2278).",
            S1, [shift(1)], [], partly, [],
        ),
    ]  # fmt: skip
