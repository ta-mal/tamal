"""#1250: the shared corte cases of the hand-in lines (see `build_shift_vectors.py`): the cash
waiters took at the table, on their phones, into the cashier tablet's open shift."""

from typing import Any
from uuid import UUID

from pos_documents import CASHIER, WAITER, at, edit, event, line, order, payment, shift, uid

from tamal_contracts import pos as p

S1 = uid(8, 1)
OTHER = UUID(int=15)
"""A second waiter; sorts after `WAITER` (11)."""


def _closed(doc: p.Order, t: float) -> p.Order:
    instant: dict[str, Any] = {"closed_at": at(t)}
    return edit(doc, t, status=p.OrderStatus.closed, events=[event(1, "closed", t=t)], **instant)


def _sale(n: int, pay: p.Payment, by: UUID) -> p.Order:
    taken = pay.model_copy(update={"created_by": by})
    doc = order([line(1, pay.amount, device=n)], payments=[taken], id=uid(9, n), folio=f"A-{n:04d}")
    return _closed(doc, 20 + n)


def hand_ins() -> list[tuple[Any, ...]]:
    """Two waiters' cash on their phones (one with a tip), a waiter's card, the cashier's own
    cash on her phone, and a waiter's cash on the cashier's tablet: only the three cash payments
    the two waiters took on phones are hand-ins."""
    docs = [
        _sale(1, payment(1, 30000, method="cash", t=10, shift_id=S1, device=1), WAITER),
        _sale(2, payment(2, 12000, method="cash", t=11, tip=2000, shift_id=S1, device=1), WAITER),
        _sale(3, payment(3, 5000, method="cash", t=12, shift_id=S1, device=2), OTHER),
        _sale(4, payment(4, 7000, method="card", t=13, shift_id=S1, device=1), WAITER),
        _sale(5, payment(5, 4000, method="cash", t=14, shift_id=S1, device=1), CASHIER),
        _sale(6, payment(6, 3000, method="cash", t=15, shift_id=S1, device=0), WAITER),
    ]
    return [
        (
            "hand_ins",
            "Cash two waiters took on their phones is a hand-in line each, by person; a card, the "
            "cashier's own cash and cash taken on the cashier's tablet are none.",
            S1, [shift(1)], docs, [], [],
        ),
    ]  # fmt: skip


def hand_ins_flood() -> list[tuple[Any, ...]]:
    """52 people hand in cash: 50 lines are kept (the smallest two are left off), 2 omitted, and
    the money counts every payment."""
    docs = [
        _sale(
            n,
            payment(1, 1000 + n, method="cash", t=10, shift_id=S1, device=1),
            UUID(int=1000 + n),
        )
        for n in range(1, 53)
    ]
    return [
        (
            "hand_ins_flood",
            "52 people hand in cash: 50 lines are listed (the biggest), 2 omitted, all counted in "
            "the money.",
            S1, [shift(1)], docs, [], [],
        ),
    ]  # fmt: skip
