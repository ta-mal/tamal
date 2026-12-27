"""#1656 (proposed, "retiro-fuerte"): the shared corte cases of the drops to the safe
(`safe_drops`, `safe_drops_over`, see `build_shift_vectors.py`), so the tablet's corte sums them
as the server's does."""

from typing import Any
from uuid import UUID

from pos_documents import at, cash, edit, event, line, order, payment, shift, shift_close, uid

from tamal_contracts import pos as p
from tamal_contracts.pos import SAFE_DROP_REASON

S1 = uid(8, 1)


def _drop(n: int, amount: int, t: float, **fields: Any) -> p.CashMovement:
    return cash(n, amount, shift_id=S1, t=t, kind=p.CashMovementKind.withdrawal,
                reason_code=SAFE_DROP_REASON, **fields)  # fmt: skip


def _sale(n: int, amount: int, t: float) -> p.Order:
    pay = payment(n, amount, method="cash", t=t, shift_id=S1)
    doc = order([line(n, amount)], payments=[pay], id=uid(9, n), folio=f"A-{n:04d}")
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1),
                events=[event(n, "closed", t=t + 1)])  # fmt: skip


def safe_drops() -> list[tuple[Any, ...]]:
    """Drops to the safe beside a bank deposit, a supplier payment and a withdrawal for another
    reason; a drop typed wrong and corrected; a drop of more than the drawer held, open and
    closed."""
    typo = _drop(4, 300000, 50)
    moves = [
        cash(1, 20000, shift_id=S1, t=20, reason_code="bank_deposit"),
        cash(2, 5000, shift_id=S1, t=22, reason_code="supplier_payment"),
        cash(3, 7000, shift_id=S1, t=24, kind=p.CashMovementKind.withdrawal, reason_code="change"),
        _drop(5, 100000, 30),
        typo,
        cash(6, 250000, shift_id=S1, t=55, kind=p.CashMovementKind.correction,
             corrects_id=typo.id, reason_code=SAFE_DROP_REASON),
    ]  # fmt: skip
    over = [_drop(7, 200000, 30)]
    closed = shift(1, close=shift_close(60, 0), t=60)
    # review R1: a correction that gives back more than its drop (a rogue device) counts 0 there;
    # a drop the drawer covered, then a supplier paid past what was left
    small = _drop(8, 10000, 30)
    rogue = [small, cash(9, 15000, shift_id=S1, t=40, kind=p.CashMovementKind.correction,
                         corrects_id=small.id, reason_code=SAFE_DROP_REASON)]  # fmt: skip
    after = [_drop(10, 100000, 30), cash(11, 80000, shift_id=S1, t=40,
                                         reason_code="supplier_payment")]  # fmt: skip
    return [
        (
            "safe_drops_apart",
            "Drops to the safe are summed apart from a bank deposit, a supplier payment and a "
            "withdrawal for another reason, each less its correction; they leave the drawer "
            "like any withdrawal (#1656).",
            S1, [shift(1), shift(2, device_id=UUID(int=21))], [_sale(1, 300000, 10)], moves, [],
        ),
        (
            "safe_drops_over_open",
            "A drop of more than the drawer held is kept; the corte says how far below zero it "
            "left the drawer (#1656).",
            S1, [shift(1)], [], over, [],
        ),
        (
            "safe_drops_over_closed",
            "The same over-drop on a closed corte, read against the cash it was counted "
            "against (#1656).",
            S1, [closed], [], over, [],
        ),
        (
            "safe_drops_corrected_below_zero",
            "A correction that gives back more than its drop: that drop counts 0, never less "
            "(#1656).",
            S1, [shift(1)], [], rogue, [],
        ),
        (
            "safe_drops_below_zero_after_cash_out",
            "A drop the drawer covered, then a supplier paid past what was left: the corte says "
            "how far the drawer is below zero, all of it (#1656, review R1).",
            S1, [shift(1)], [], after, [],
        ),
    ]  # fmt: skip
