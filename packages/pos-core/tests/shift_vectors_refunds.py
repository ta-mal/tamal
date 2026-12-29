"""#1489, #1433: the shared corte cases of a waiter's cash at the table that was refunded (see
`build_shift_vectors.py`).

- #1489, replaced by #1824 (proposed): register 2's cashier (device id 22, shift `S2`, open)
  reverses Pedro's cash charged into `S1` (register 1). The register moves no money: cash no
  receipt covers went back from Pedro's hand (his no more, out of no drawer); cash a drawer
  received is given back by that drawer. One he undoes himself never left his hand either.
- #1433: a hand-in taken before the close and refunded after it stays in the money the close
  counted, so it stays his line.
"""

from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    MANAGER,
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
    shift_close,
    uid,
)

from tamal_contracts import pos as p

S1, S2 = uid(8, 1), uid(8, 2)
REGISTER_2 = UUID(int=22)


def _at_table(n: int, amount: int, back: p.PaymentReversal | None) -> p.Order:
    pay = payment(n, amount, method="cash", t=10 + n, shift_id=S1, device=1)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": True, "reversal": back})
    doc = order([line(n, amount, device=2)], payments=[pay], id=uid(9, n), folio=f"A-{n:04d}")
    closing = event(1, "closed", t=20 + n)
    return edit(doc, 20 + n, status=p.OrderStatus.closed, closed_at=at(20 + n), events=[closing])


def hand_ins_refunded_elsewhere() -> list[tuple[Any, ...]]:
    """Pedro's 100.00 reversed by register 2's cashier, his 50.00 undone by him there (neither
    moved a drawer's money), and his 30.00 he still holds."""
    second = shift(2, device_id=REGISTER_2, opened_at=at(5))
    sales = [
        _at_table(1, 10000, reversal(40, by=CASHIER, authorized_by=MANAGER, device_id=REGISTER_2)),
        _at_table(2, 5000, reversal(41, by=WAITER, device_id=REGISTER_2)),
        _at_table(3, 3000, None),
    ]
    shifts = [shift(1), second]
    return [
        (
            "hand_ins_refunded_on_another_register",
            "Register 2's cashier reversed Pedro's 100.00 before Recibir and he undid his 50.00 "
            "himself there: both went back from his hand (#1824). He holds 30.00, so he has "
            "30.00 to hand over, and this drawer expects its float.",
            S1, shifts, sales, [], [],
        ),
        (
            "refund_paid_by_another_register",
            "The same documents, register 2's shift: since #1824 it paid nothing back (the cash "
            "was never in a drawer), so it expects its float; it has no hand-in.",
            S2, shifts, sales, [], [],
        ),
    ]  # fmt: skip


def hand_ins_received_then_refunded_elsewhere() -> list[tuple[Any, ...]]:
    """Pedro's 100.00 is received, then register 2's cashier reverses it: received in `S1` by its
    own cashier, or in `S2` itself (#1511, `from_shift_id`). Since #1824 the drawer that received
    it gives it back (#1489 had register 2's drawer pay it and the receiving one keep it)."""
    second = shift(2, device_id=REGISTER_2, opened_at=at(5))
    shifts = [shift(1), second]
    back = reversal(40, by=CASHIER, authorized_by=MANAGER, device_id=REGISTER_2)
    sales = [_at_table(1, 10000, back)]
    pay = sales[0].payments[0].id
    here = cash(
        1, 10000, shift_id=S1, t=30, kind=p.CashMovementKind.cash_in,
        reason_code="waiter_hand_in", from_staff_id=WAITER, covers_payment_ids=[pay],
    )  # fmt: skip
    there = cash(
        2, 10000, shift_id=S2, t=30, kind=p.CashMovementKind.cash_in, device_id=REGISTER_2,
        reason_code="waiter_hand_in", from_staff_id=WAITER, from_shift_id=S1,
        covers_payment_ids=[pay],
    )  # fmt: skip
    return [
        (
            "hand_ins_received_then_refunded_on_another_register",
            "This drawer received Pedro's 100.00, then register 2's cashier reversed it: this "
            "drawer gives the 100.00 back (it expects its float) and lists it as handed over of "
            "a reverted payment; Pedro owes nothing.",
            S1, shifts, sales, [here], [],
        ),
        (
            "refund_of_cash_received_elsewhere_paid_by_another_register",
            "The same documents, register 2's shift: it never held that cash, so it pays nothing "
            "back and expects its float.",
            S2, shifts, sales, [here], [],
        ),
        (
            "hand_ins_received_and_refunded_on_another_register",
            "Register 2's drawer received Pedro's 100.00 charged here and then refunded it: he "
            "owes nothing here, and this drawer expects its float.",
            S1, shifts, sales, [there], [],
        ),
        (
            "refund_of_cash_it_received_paid_by_another_register",
            "The same documents, register 2's shift: it received the 100.00 and gives it back "
            "(#1824), so it expects its float and lists it as handed over of a reverted payment.",
            S2, shifts, sales, [there], [],
        ),
    ]  # fmt: skip


def hand_ins_refunded_after_close() -> list[tuple[Any, ...]]:
    """#1433: Pedro's 120.00 taken before the close (at 100) and refunded after it (at 150)."""
    closed = shift(1, close=shift_close(100, 150000, by=CASHIER))
    sale = _at_table(1, 12000, reversal(150, by=CASHIER, authorized_by=MANAGER))
    return [
        (
            "hand_ins_refunded_after_close",
            "Pedro's 120.00 taken before the close and refunded after it stays in the money the "
            "close counted: still in the cash total and still his line to hand over.",
            S1, [closed], [sale], [], [],
        ),
    ]  # fmt: skip
