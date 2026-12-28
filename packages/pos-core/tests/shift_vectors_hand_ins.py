"""#1250, #1449: the shared corte cases of the hand-in lines (see `build_shift_vectors.py`): the
cash waiters took at the table (`Payment.at_table`) in the cashier tablet's open shift. It is in
no expected cash until the cashier receives it (`cash_in` with `from_staff_id`)."""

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
            "The cashier received 300.00 of Pedro's cash and the sale was then refunded: the "
            "money left the drawer with the refund, so the drawer expects the float again.",
            S1, [shift(1)],
            [
                _closed(
                    order(
                        [line(2, 30000, device=2)],
                        payments=[
                            payment(
                                2, 30000, method="cash", t=11, shift_id=S1, device=1
                            ).model_copy(
                                update={
                                    "created_by": WAITER,
                                    "at_table": True,
                                    "reversal": reversal(35),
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
                cash(1, 30000, shift_id=S1, t=30, kind=p.CashMovementKind.cash_in,
                     reason_code="waiter_hand_in", from_staff_id=WAITER),
            ],
            [],
        ),
        (
            "hand_ins_tips_kept_card_tips_paid",
            "#1576 (propina-tuya): Pedro keeps his 20.00 of cash tips, so only the 120.00 for "
            "the sale is his hand-in; an older tablet received 140.00 (his tip in it), which "
            "counts the 120.00 once; the cashier pays his 70.00 card sale's 10.00 tip from the "
            "drawer (a tip_payout naming the card payment): 1,500.00 + 120.00 - 10.00.",
            S1, [shift(1)],
            [
                _sale(2, payment(2, 12000, method="cash", t=11, tip=2000, shift_id=S1,
                                 device=1), WAITER),
                _sale(4, payment(4, 7000, method="card", t=13, tip=1000, shift_id=S1,
                                 device=1), WAITER),
            ],
            [
                cash(1, 14000, shift_id=S1, t=30, kind=p.CashMovementKind.cash_in,
                     reason_code="waiter_hand_in", from_staff_id=WAITER,
                     covers_payment_ids=[uid(6, 2, 1)]),
                cash(2, 1000, shift_id=S1, t=31, kind=p.CashMovementKind.tip_payout,
                     reason_code="waiter_card_tips", from_staff_id=WAITER,
                     covers_payment_ids=[uid(6, 4, 1)]),
            ],
            [],
        ),
    ]  # fmt: skip


def _at_table(n: int, amount: int, back: p.PaymentReversal | None = None) -> p.Order:
    pay = payment(n, amount, method="cash", t=10 + n, shift_id=S1, device=1)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": True, "reversal": back})
    doc = order([line(n, amount, device=2)], payments=[pay], id=uid(9, n), folio=f"A-{n:04d}")
    return _closed(doc, 20 + n)


def _receipt(n: int, amount: int, covers: list[UUID] | None, t: float = 30) -> p.CashMovement:
    return cash(
        n, amount, shift_id=S1, t=t, kind=p.CashMovementKind.cash_in,
        reason_code="waiter_hand_in", from_staff_id=WAITER, covers_payment_ids=covers,
    )  # fmt: skip


TABLET = UUID(int=20)
"""The register of `shift(1)`. #1485 read a reversal made there as paid from its drawer; since
#1824 the device moves no money."""


def hand_ins_covered() -> list[tuple[Any, ...]]:
    """#1475, #1485 (proposed): a receipt names the payments it covers, and a reversal the device
    it was made on."""
    first, newer = uid(6, 1, 1), uid(6, 2, 1)
    return [
        (
            "hand_ins_refund_after_a_covering_receipt",
            "Pedro took 100.00, the cashier received it naming that payment, Pedro took 50.00 "
            "more, then the 100.00 was refunded: the drawer paid it back, so it expects the "
            "float, and Pedro still has 50.00 to hand over.",
            S1, [shift(1)],
            [_at_table(1, 10000, reversal(40, device_id=TABLET)), _at_table(2, 5000)],
            [_receipt(1, 10000, [first])],
            [],
        ),
        (
            "hand_ins_refund_on_the_register_before_recibir",
            "Pedro took 100.00 and the cashier reversed it on the register before receiving it, "
            "and his 50.00 was reversed on his own phone: neither was ever in the drawer, so both "
            "went back from his hand (#1824): he owes nothing and the drawer expects its float.",
            S1, [shift(1)],
            [
                _at_table(1, 10000, reversal(40, device_id=TABLET)),
                _at_table(2, 5000, reversal(41, device_id=UUID(int=21))),
            ],
            [],
            [],
        ),
        (
            "hand_ins_receipt_corrected_below_what_it_covers",
            "The cashier received Pedro's 100.00 naming it, then corrected the receipt by -30.00 "
            "and received 20.00 more covering nothing new: he still has 10.00 to hand over.",
            S1, [shift(1)],
            [_at_table(1, 10000), _at_table(2, 5000)],
            [
                _receipt(1, 10000, [first]),
                cash(2, -3000, shift_id=S1, t=31, kind=p.CashMovementKind.correction,
                     reason_code="typo", corrects_id=uid(5, 1)),
                _receipt(3, 2000, [], t=32),
                _receipt(4, 5000, [newer], t=33),
            ],
            [],
        ),
        (
            "hand_ins_old_receipt_and_a_refund_on_the_register",
            "A receipt from before v0.93.0 received Pedro's 100.00 and 50.00 by amount; the "
            "100.00 was then refunded on the register: the drawer paid it, Pedro owes nothing.",
            S1, [shift(1)],
            [_at_table(1, 10000, reversal(40, device_id=TABLET)), _at_table(2, 5000)],
            [_receipt(1, 15000, None)],
            [],
        ),
        (
            "hand_ins_taken_and_undone_on_the_register",
            "Pedro, signed in on the register, took 100.00 there and undid it himself at once: "
            "no money moved, so the drawer expects the float and Pedro owes nothing.",
            S1, [shift(1)],
            [_closed(order(
                [line(1, 10000, device=2)],
                payments=[payment(1, 10000, method="cash", t=11, shift_id=S1).model_copy(
                    update={"created_by": WAITER, "at_table": True,
                            "reversal": reversal(12, by=WAITER, device_id=TABLET).model_copy(
                                update={"reason_code": "undo_charge"})})],
                id=uid(9, 1), folio="A-0001"), 21)],
            [],
            [],
        ),
        (
            "hand_ins_receipt_for_cash_the_server_cleared",
            "The register received Pedro's 100.00 naming that payment, but the server stored the "
            "payment as plain drawer cash (`table_cash_cleared`): the drawer holds the 100.00 "
            "once, so the receipt is taken back and Pedro owes nothing.",
            S1, [shift(1)],
            [_sale(1, payment(1, 10000, method="cash", t=11, shift_id=S1, device=1), WAITER,
                   table=False)],
            [_receipt(1, 10000, [uid(6, 1, 1)])],
            [],
        ),
    ]  # fmt: skip


def hand_ins_after_close() -> list[tuple[Any, ...]]:
    """#1487 (proposed): the cash a closed shift left with Pedro is received in the next open
    shift (a `cash_in` naming the closed shift, `from_shift_id`), and then corrected."""
    left = p.HandInLeft(staff_id=WAITER, amount=13000)
    closed = shift(
        1,
        close=shift_close(25, 150000, by=MANAGER).model_copy(update={"hand_ins_left": [left]}),
        t=25,
    )
    following = shift(2, t=26)
    sales = [
        _at_table(1, 13000),
        _sale(2, payment(2, 5000, method="cash", t=27, shift_id=following.id, device=1), WAITER),
    ]
    late = cash(
        1,
        13000,
        shift_id=following.id,
        t=30,
        kind=p.CashMovementKind.cash_in,
        reason_code="waiter_hand_in",
        from_staff_id=WAITER,
        from_shift_id=S1,
        created_by=MANAGER,
    )
    fix = cash(
        2,
        -3000,
        shift_id=following.id,
        t=31,
        kind=p.CashMovementKind.correction,
        reason_code="typo",
        corrects_id=uid(5, 1),
    )
    return [
        (
            "hand_ins_received_after_close",
            "A manager closed the shift leaving Pedro's 130.00; the next shift received it and "
            "then corrected the receipt by -30.00: the closed corte says 100.00 received after "
            "the close and 30.00 still to hand over, and its drawer's sum is unchanged.",
            S1, [closed, following], sales, [late, fix], [],
        ),
        (
            "hand_ins_received_from_a_closed_shift",
            "The next shift: the 130.00 from the closed corte, corrected to 100.00, is in its "
            "drawer's sum and is no receipt of Pedro's 50.00 taken at a table in it.",
            following.id, [closed, following], sales, [late, fix], [],
        ),
    ]  # fmt: skip


def hand_ins_written_off() -> list[tuple[Any, ...]]:
    """#1502 (proposed): of the 130.00 a closed shift left with Pedro, the next shift received
    30.00 and a manager wrote off the 100.00 nobody will hand over (a `write_off` naming the
    closed shift): the closed corte owes nothing, and no drawer moves for the write-off."""
    left = p.HandInLeft(staff_id=WAITER, amount=13000)
    closed = shift(
        1,
        close=shift_close(25, 150000, by=MANAGER).model_copy(update={"hand_ins_left": [left]}),
        t=25,
    )
    following = shift(2, t=26)
    sales = [_at_table(1, 13000)]
    late = cash(
        1,
        3000,
        shift_id=following.id,
        t=30,
        kind=p.CashMovementKind.cash_in,
        reason_code="waiter_hand_in",
        from_staff_id=WAITER,
        from_shift_id=S1,
        created_by=MANAGER,
    )
    off = cash(
        2,
        10000,
        shift_id=following.id,
        t=31,
        kind=p.CashMovementKind.write_off,
        reason_code="write_off_left",
        from_staff_id=WAITER,
        from_shift_id=S1,
        created_by=MANAGER,
    )
    return [
        (
            "hand_ins_written_off",
            "A manager closed the shift leaving Pedro's 130.00; the next shift received 30.00 "
            "and a manager wrote off the other 100.00: the closed corte says 30.00 received "
            "after the close, 100.00 written off and nothing to hand over.",
            S1, [closed, following], sales, [late, off], [],
        ),
        (
            "hand_ins_write_off_moves_no_drawer",
            "The next shift: the 30.00 received is in its drawer's sum; the 100.00 written off "
            "is in no drawer and is no hand-in of this shift.",
            following.id, [closed, following], sales, [late, off], [],
        ),
    ]  # fmt: skip


def hand_ins_elsewhere() -> list[tuple[Any, ...]]:
    """#1522 (proposed): another open shift's drawer received Pedro's 130.00 charged into this
    shift (`from_shift_id` with `covers_payment_ids`) and corrected it down by 30.00; a second
    receipt there the server held as not a cashier's receives nothing here. The corte says 100.00
    received elsewhere, and 30.00 plus his uncovered 50.00 still to hand over."""
    following = shift(2, t=26, device_id=UUID(int=21))
    sales = [_at_table(1, 13000), _at_table(2, 5000)]
    away: dict[str, Any] = {
        "shift_id": following.id, "kind": p.CashMovementKind.cash_in,
        "reason_code": "waiter_hand_in", "from_staff_id": WAITER, "from_shift_id": S1,
    }  # fmt: skip
    got = cash(1, 13000, t=30, covers_payment_ids=[sales[0].payments[0].id], **away)
    lowered = cash(
        2, -3000, shift_id=following.id, t=31, kind=p.CashMovementKind.correction,
        reason_code="counted_wrong", corrects_id=got.id,
    )  # fmt: skip
    held = cash(
        3, 5000, t=32, covers_payment_ids=[sales[1].payments[0].id],
        flags=[p.SyncFlag.permission_missing], **away,
    )  # fmt: skip
    return [
        (
            "hand_ins_received_elsewhere",
            "Another open shift received Pedro's 130.00 and corrected it down by 30.00; a held "
            "receipt of his 50.00 receives nothing: 100.00 received elsewhere, 80.00 to hand over.",
            S1, [shift(1, t=0), following], sales, [got, lowered, held], [],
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
