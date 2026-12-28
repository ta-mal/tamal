"""#1824 (proposed, recommended default "revertido-no-se-entrega"): the shared corte cases of a
waiter's cash at the table that was reversed (see `build_shift_vectors.py`).

- Waiter loop round 51: three cash payments at the table reversed on the register by a manager
  and charged by card: nothing is Pedro's to hand over and no drawer paid anything back.
- A revert after "Recibir": the receiving drawer gives the cash back, and the corte says Pedro
  handed over that much of a reverted payment (`HandIn.reverted`).
- Review round 1: another drawer gives back only what its receipts took in from him, never for a
  receipt naming another person, and not after its own close counted the cash.
- Review round 4: a receipt's total follows its chain of corrections, and a held correction its
  drawer already counts is never given back again.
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


def _fix(
    n: int, of: p.CashMovement, amount: int, t: float, shift_id: UUID, **fields: Any
) -> p.CashMovement:
    """A correction of `of` in its shift (`shift_id`)."""
    return cash(
        n, amount, shift_id=shift_id, t=t, kind=p.CashMovementKind.correction,
        reason_code="counted_wrong", corrects_id=of.id, device_id=of.device_id, **fields,
    )  # fmt: skip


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
    # skeptic review round 3: a 1.00 receipt of the reversed payment and a 30.00 one of a live one
    both_there = [
        there.model_copy(update={"amount": 100}),
        there.model_copy(
            update={"id": uid(5, 98), "amount": 3000, "covers_payment_ids": [uid(6, 7, 1)]}
        ),
    ]
    # security review round 3: reversed at 20, before register 2's receipt at 30 that names it
    # beside his live 30.00
    first = on_phone.payments[0].model_copy(
        update={"reversal": reversal(20, by=MANAGER, authorized_by=MANAGER, device_id=PHONE)}
    )
    early = on_phone.model_copy(update={"payments": [first, *on_phone.payments[1:]]})
    after = there.model_copy(
        update={
            "id": uid(5, 99),
            "amount": 3000,
            "covers_payment_ids": [uid(6, 1, 1), uid(6, 7, 1)],
        }
    )
    # security review round 4: a -230.00 correction of register 2's receipt made without the
    # permission (held), and receipts of 30.00 naming his 230.00 and his live 30.00 with +30.00
    # correcting each and -30.00 correcting that correction
    held = _fix(90, there, -23000, 31, S2, flags=[p.SyncFlag.permission_missing])
    named_there = there.model_copy(
        update={"amount": 3000, "covers_payment_ids": [uid(6, 1, 1), uid(6, 7, 1)]}
    )
    up_there = _fix(91, named_there, 3000, 31, S2)
    chain_there = [named_there, up_there, _fix(92, up_there, -3000, 32, S2)]
    named_here = receipt.model_copy(
        update={"amount": 3000, "covers_payment_ids": [uid(6, 1, 1), uid(6, 7, 1)]}
    )
    up_here = _fix(93, named_here, 3000, 31, S1)
    chain_here = [named_here, up_here, _fix(94, up_here, -3000, 32, S1)]
    # skeptic review round 5: two devices each took 120.00 off the 230.00 receipt (it stands at
    # -10.00), beside a 45.00 one of his other reversed payment
    third_here = _cash_then_card(3, 4500, 450)
    below_here = [
        receipt, receipt.model_copy(update={"id": uid(5, 96), "amount": 4500,
                                            "covers_payment_ids": [uid(6, 3, 1)]}),
        _fix(89, receipt, -12000, 31, S1), _fix(88, receipt, -12000, 32, S1),
    ]  # fmt: skip
    third_there = _cash_then_card(3, 4500, 450, device=PHONE)
    below_there = [
        there, there.model_copy(update={"id": uid(5, 95), "amount": 4500,
                                        "covers_payment_ids": [uid(6, 3, 1)]}),
        _fix(87, there, -12000, 31, S2), _fix(86, there, -12000, 32, S2),
    ]  # fmt: skip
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
            "Reviews rounds 2 and 3: one 1.00 receipt names Pedro's 230.00 (reversed since) and "
            "his live 30.00: what it took in goes to the live payment first, so the drawer keeps "
            "the 1.00, gives nothing back, and he still owes 29.00.",
            S1, [shift(1)], [received, _live(7, 3000)],
            [receipt.model_copy(update={"amount": 100,
                                        "covers_payment_ids": [uid(6, 1, 1), uid(6, 7, 1)]})], [],
        ),
        (
            "hand_ins_short_receipt_here_and_live_receipt_then_reverted",
            "Skeptic review round 3: a 1.00 receipt names Pedro's 230.00 (reversed since), a "
            "30.00 one only his live 30.00: the drawer gives back the 1.00 and keeps the 30.00, "
            "and he owes nothing.",
            S1, [shift(1)], [received, _live(7, 3000)],
            [receipt.model_copy(update={"amount": 100}),
             receipt.model_copy(update={"id": uid(5, 97), "amount": 3000,
                                        "covers_payment_ids": [uid(6, 7, 1)]})], [],
        ),
        (
            "hand_ins_short_and_live_receipts_elsewhere_then_reverted",
            "Skeptic review round 3, register 2's shift: the same two receipts there of Pedro's "
            "cash charged into shift 1; register 2 gives back only the 1.00 and keeps the 30.00.",
            S2, shifts, [on_phone, _live(7, 3000)], both_there, [],
        ),
        (
            "hand_ins_receipt_elsewhere_after_the_reversal_names_it_and_live_cash",
            "Security review round 3, register 2's shift: Pedro's 230.00 was reversed at 20; at "
            "30 he hands over his live 30.00 and the receipt names both: register 2 keeps the "
            "30.00 and gives nothing back.",
            S2, shifts, [early, _live(7, 3000)], [after], [],
        ),
        (
            "hand_ins_receipt_elsewhere_after_the_reversal_names_it_and_live_cash_charged_here",
            "Security review round 3, shift 1: Pedro owes nothing here.",
            S1, shifts, [early, _live(7, 3000)], [after], [],
        ),
        (
            "hand_ins_short_and_live_receipts_elsewhere_then_reverted_charged_here",
            "Skeptic review round 3, shift 1: Pedro has nothing to hand over here.",
            S1, shifts, [on_phone, _live(7, 3000)], both_there, [],
        ),
        (
            "hand_ins_received_elsewhere_held_correction_then_reverted",
            "Security review round 4: register 2 received Pedro's 230.00, then took it off with "
            "a correction made without the permission (held: its drawer counts it); the "
            "reversal gives nothing more back (it expects its float).",
            S2, shifts, [on_phone], [there, held], [],
        ),
        (
            "hand_ins_receipt_elsewhere_chain_of_corrections_then_reverted",
            "Security review round 4: register 2's 30.00 receipt names Pedro's 230.00 (reversed "
            "since) and his live 30.00; +30.00 corrects it and -30.00 corrects that correction, "
            "so it took in 30.00, the live payment's: it keeps it and gives nothing back.",
            S2, shifts, [on_phone, _live(7, 3000)], chain_there, [],
        ),
        (
            "hand_ins_receipt_here_chain_of_corrections_then_reverted",
            "Security review round 4, the same in Pedro's own drawer: it keeps the 30.00 "
            "(float + 30.00), he owes nothing and handed over 30.00.",
            S1, [shift(1)], [received, _live(7, 3000)], chain_here, [],
        ),
        (
            "hand_ins_receipt_here_corrected_below_zero_then_reverted",
            "Skeptic review round 5: the 230.00 receipt stands at -10.00 after two -120.00 "
            "corrections, beside a 45.00 one; both payments reversed since: the receipts took "
            "in 35.00, so the drawer gives back 35.00 (it expects its float) and Pedro owes "
            "nothing.",
            S1, [shift(1)], [received, third_here], below_here, [],
        ),
        (
            "hand_ins_receipt_elsewhere_corrected_below_zero_then_reverted",
            "Skeptic review round 5, the same in register 2's open shift: it gives back the "
            "35.00 its receipts took in (it expects its float).",
            S2, shifts, [on_phone, third_there], below_there, [],
        ),
        (
            "hand_ins_received_elsewhere_reversed_after_that_close",
            "Skeptic review round 1: register 2 received Pedro's 230.00 and closed at 35 counting "
            "it; the reversal came at 41: its close counted that cash, so it stays in (it "
            "expects its float + 230.00) and nothing is listed.",
            S2, [shift(1), closed_2], [on_phone], [there], [],
        ),
    ]  # fmt: skip
