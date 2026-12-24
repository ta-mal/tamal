"""#1250, #1449: the shared corte cases of the hand-in lines (see `build_shift_vectors.py`): the
cash waiters took at the table (`Payment.at_table`) in the cashier tablet's open shift. It is in
no expected cash until the cashier receives it (`cash_in` with `from_staff_id`)."""

from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    WAITER,
    at,
    cash,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    shift,
    uid,
)

from tamal_contracts import pos as p

S1 = uid(8, 1)
OTHER = UUID(int=15)
"""A second waiter; sorts after `WAITER` (11)."""


def _closed(doc: p.Order, t: float) -> p.Order:
    instant: dict[str, Any] = {"closed_at": at(t)}
    return edit(doc, t, status=p.OrderStatus.closed, events=[event(1, "closed", t=t)], **instant)


def _sale(n: int, pay: p.Payment, by: UUID, *, table: bool = True) -> p.Order:
    taken = pay.model_copy(update={"created_by": by, "at_table": table})
    doc = order([line(1, pay.amount, device=n)], payments=[taken], id=uid(9, n), folio=f"A-{n:04d}")
    return _closed(doc, 20 + n)


def _docs() -> list[p.Order]:
    return [
        _sale(1, payment(1, 30000, method="cash", t=10, shift_id=S1, device=1), WAITER),
        _sale(2, payment(2, 12000, method="cash", t=11, tip=2000, shift_id=S1, device=1), WAITER),
        _sale(3, payment(3, 5000, method="cash", t=12, shift_id=S1, device=2), OTHER),
        _sale(4, payment(4, 7000, method="card", t=13, shift_id=S1, device=1), WAITER),
        _sale(5, payment(5, 4000, method="cash", t=14, shift_id=S1, device=1),
              CASHIER, table=False),
        _sale(6, payment(6, 3000, method="cash", t=15, shift_id=S1, device=0), WAITER),
        _sale(7, payment(7, 2000, method="cash", t=16, shift_id=S1, device=1),
              WAITER, table=False),
    ]  # fmt: skip


def hand_ins() -> list[tuple[Any, ...]]:
    """Two waiters' cash at the table (one with a tip, one of them on the cashier's own tablet),
    a waiter's card, the cashier's own cash and a waiter's cash not marked at the table: only the
    four marked cash payments are hand-ins, and they are not in the expected cash."""
    return [
        (
            "hand_ins",
            "Cash two waiters took at the table is a hand-in line each, by person, and is in no "
            "expected cash; a card, the cashier's own cash and cash not marked at the table are "
            "none (and the unmarked cash is in the drawer).",
            S1, [shift(1)], _docs(), [], [],
        ),
        (
            "hand_ins_received",
            "The cashier received 300.00 of Pedro's cash and 90.00 of another waiter's, which a "
            "correction then lowers to 50.00: the line says what is received and the drawer "
            "expects it.",
            S1, [shift(1)], _docs(),
            [
                cash(1, 30000, shift_id=S1, t=30, kind=p.CashMovementKind.cash_in,
                     reason_code="waiter_hand_in", from_staff_id=WAITER),
                cash(2, 9000, shift_id=S1, t=31, kind=p.CashMovementKind.cash_in,
                     reason_code="waiter_hand_in", from_staff_id=OTHER),
                cash(3, -4000, shift_id=S1, t=32, kind=p.CashMovementKind.correction,
                     reason_code="typo", corrects_id=uid(5, 2)),
            ],
            [],
        ),
        (
            "hand_ins_refunded_after_receipt",
            "The cashier received 300.00 of Pedro's cash and 120.00 of his sale was then "
            "refunded: only what he still has in the shift is in the drawer's expected cash.",
            S1, [shift(1)],
            [
                _sale(1, payment(1, 30000, method="cash", t=10, shift_id=S1, device=1), WAITER),
                _closed(
                    order(
                        [line(2, 12000, device=2)],
                        payments=[
                            payment(
                                2, 12000, method="cash", t=11, shift_id=S1, device=1
                            ).model_copy(
                                update={
                                    "created_by": WAITER,
                                    "at_table": True,
                                    "reversal": reversal(12),
                                }
                            )
                        ],
                        id=uid(9, 2),
                        folio="A-0002",
                    ),
                    22,
                ),
            ],
            [
                cash(1, 42000, shift_id=S1, t=30, kind=p.CashMovementKind.cash_in,
                     reason_code="waiter_hand_in", from_staff_id=WAITER),
            ],
            [],
        ),
    ]  # fmt: skip


def hand_ins_flood() -> list[tuple[Any, ...]]:
    """52 people hand in cash: 50 lines are kept (the smallest two are left off), 2 omitted, and
    every payment is a sale in the money."""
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
            "the sales.",
            S1, [shift(1)], docs, [], [],
        ),
    ]  # fmt: skip
