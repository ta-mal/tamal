"""#1824 (proposed, recommended default "revertido-no-se-entrega"): the shared corte cases of a
waiter's cash at the table that was reversed (see `build_shift_vectors.py`).

- Waiter loop round 51: three cash payments at the table reversed on the register by a manager
  and charged by card: nothing is Pedro's to hand over and no drawer paid anything back.
- A revert after "Recibir": the receiving drawer gives the cash back, and the corte says Pedro
  handed over that much of a reverted payment (`HandIn.reverted`).
- Review round 1: another drawer gives back only what its receipts took in from him, never for a
  receipt naming another person, and not after its own close counted the cash.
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
REGISTER, PHONE, REGISTER_2 = UUID(int=20), UUID(int=21), UUID(int=22)
"""`REGISTER` is the register of `shift(1)`: where the manager reversed round 51's payments."""


def _cash_then_card(
    n: int, amount: int, tip: int, *, card: bool = True, device: UUID = REGISTER
) -> p.Order:
    """Pedro's cash at the table on table `n` (`amount` + `tip`), reversed on `device` at
    40 + n; with `card`, charged by card for the same at 45 + n."""
    back = reversal(40 + n, by=MANAGER, authorized_by=MANAGER, device_id=device)
    pay = payment(n, amount, method="cash", t=10 + n, tip=tip, shift_id=S1, device=1)
    pays = [pay.model_copy(update={"created_by": WAITER, "at_table": True, "reversal": back})]
    if card:
        by_card = payment(n, amount, method="card", t=45 + n, tip=tip, shift_id=S1, device=2)
        pays.append(by_card.model_copy(update={"created_by": WAITER}))
    doc = order([line(n, amount, device=2)], payments=pays, id=uid(9, n), folio=f"A-{n:04d}")
    closing = event(n, "closed", t=50 + n, device=1)
    return edit(doc, 50 + n, status=p.OrderStatus.closed, closed_at=at(50 + n), events=[closing])


def _live(n: int, amount: int) -> p.Order:
    """Pedro's cash at the table on table `n`, not reversed."""
    pay = payment(n, amount, method="cash", t=10 + n, shift_id=S1, device=1)
    pays = [pay.model_copy(update={"created_by": WAITER, "at_table": True})]
    doc = order([line(n, amount, device=2)], payments=pays, id=uid(9, n), folio=f"A-{n:04d}")
    closing = event(n, "closed", t=50 + n, device=1)
    return edit(doc, 50 + n, status=p.OrderStatus.closed, closed_at=at(50 + n), events=[closing])


def hand_ins_reverted() -> list[tuple[Any, ...]]:
    """Round 51's cash changed to card, and a revert after "Recibir"."""
    round_51 = [
        _cash_then_card(2, 14000, 1400),
        _cash_then_card(3, 4500, 450),
        _cash_then_card(5, 4500, 0, card=False),
    ]
    received = _cash_then_card(1, 23000, 0)
    receipt = cash(
        1, 23000, shift_id=S1, t=30, kind=p.CashMovementKind.cash_in, created_by=CASHIER,
        reason_code="waiter_hand_in", from_staff_id=WAITER, covers_payment_ids=[uid(6, 1, 1)],
    )  # fmt: skip
    shifts = [shift(1), shift(2, device_id=REGISTER_2, opened_at=at(5))]
    on_phone = _cash_then_card(1, 23000, 0, device=PHONE)
    there = cash(
        2, 23000, shift_id=S2, t=30, kind=p.CashMovementKind.cash_in, created_by=CASHIER,
        device_id=REGISTER_2, reason_code="waiter_hand_in", from_staff_id=WAITER,
        from_shift_id=S1, covers_payment_ids=[uid(6, 1, 1)],
    )  # fmt: skip
    open_2 = shift(2, device_id=REGISTER_2, opened_at=at(5))
    closed_2 = open_2.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(35, by=CASHIER)}
    )
    return [
        (
            "hand_ins_cash_changed_to_card",
            "Pedro took 140.00 + 14.00, 45.00 + 4.50 and 45.00 in cash at the table; a manager "
            "reversed each on the register and two were charged by card (the third bill was "
            "left reopened). The cash went back from his hand: he has nothing to hand over, no "
            "hand-in line, and the drawer expects its float.",
            S1, [shift(1)], round_51, [], [],
        ),
        (
            "hand_ins_reverted_after_recibir",
            "The cashier received Pedro's 230.00 naming the payment, then a manager reversed it "
            "and it was charged by card: the drawer gives the 230.00 back (it expects its "
            "float), Pedro owes nothing, and his line says he handed over 230.00 of a reverted "
            "payment.",
            S1, [shift(1)], [received], [receipt], [],
        ),
        (
            "hand_ins_received_in_another_drawer_then_reverted",
            "Register 2's open shift received Pedro's 230.00 charged into shift 1, then a "
            "manager reversed it on Pedro's phone: register 2's drawer gives the 230.00 back "
            "(it expects its float) and lists it as handed over of a reverted payment.",
            S2, shifts, [on_phone], [there], [],
        ),
        (
            "hand_ins_charged_here_received_in_another_drawer_then_reverted",
            "The same documents, shift 1: Pedro owes nothing and this drawer never held the "
            "cash, so it expects its float.",
            S1, shifts, [on_phone], [there], [],
        ),
        (
            "hand_ins_received_elsewhere_naming_another_person_then_reverted",
            "Security review round 1: register 2's receipt of 0.01 names Pedro's payment but "
            "another person: it received none of his cash, so register 2 gives nothing back "
            "(it expects its float + 0.01) and lists nothing of his.",
            S2, shifts, [on_phone], [there.model_copy(update={"from_staff_id": MANAGER,
                                                              "amount": 1})], [],
        ),
        (
            "hand_ins_short_receipt_elsewhere_then_reverted",
            "Security review round 1: register 2 received only 1.00 of Pedro's 230.00 (a short "
            "receipt naming the payment), then it was reversed: it gives back the 1.00 it took "
            "in, never more (it expects its float), and lists 1.00.",
            S2, shifts, [on_phone], [there.model_copy(update={"amount": 100})], [],
        ),
        (
            "hand_ins_short_receipt_elsewhere_then_reverted_charged_here",
            "Review round 2, the same documents, shift 1: register 2 gave back the 1.00 it took "
            "in and the guest got the other 229.00 from Pedro's hand, so he has nothing to hand "
            "over here and this drawer expects its float.",
            S1, shifts, [on_phone], [there.model_copy(update={"amount": 100})], [],
        ),
        (
            "hand_ins_short_receipt_here_then_reverted",
            "Review round 2: the cashier received only 1.00 of Pedro's 230.00 naming the payment, "
            "then it was reversed: the drawer gives back the 1.00 it took in, never 230.00 (it "
            "expects its float), Pedro owes nothing, and his line lists 1.00.",
            S1, [shift(1)], [received], [receipt.model_copy(update={"amount": 100})], [],
        ),
        (
            "hand_ins_short_receipt_here_reverted_and_live",
            "Review round 2: one 1.00 receipt names Pedro's 230.00 (reversed since) and his live "
            "30.00: what it took in goes to the reversed payment first, so the drawer gives back "
            "1.00 and the 30.00 is still his to hand over.",
            S1, [shift(1)], [received, _live(7, 3000)],
            [receipt.model_copy(update={"amount": 100,
                                        "covers_payment_ids": [uid(6, 1, 1), uid(6, 7, 1)]})], [],
        ),
        (
            "hand_ins_received_elsewhere_reversed_after_that_close",
            "Skeptic review round 1: register 2 received Pedro's 230.00 and closed at 35 counting "
            "it; the reversal came at 41: its close counted that cash, so it stays in (it "
            "expects its float + 230.00) and nothing is listed.",
            S2, [shift(1), closed_2], [on_phone], [there], [],
        ),
    ]  # fmt: skip
