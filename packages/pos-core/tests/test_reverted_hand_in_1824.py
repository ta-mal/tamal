"""#1824 (proposed, recommended default "revertido-no-se-entrega"): a reverted cash payment is
never cash a waiter owes the drawer.

Waiter loop round 51: Pedro charged three tables in cash at the table; the guests wanted card, so
a manager reopened each bill, reversed the cash payment on the register and charged it by card.
The cash went back to the guest from Pedro's hand (it was never in a drawer), so nothing is his to
hand over and no drawer paid anything back, whoever reversed it and on whatever device. Cash he
already handed over before the revert is in the drawer that received it: that drawer gives it
back (out of its expected cash, as before) and its corte says so (`HandIn.reverted`).

Every number is worked out by hand in the comments. Floats are 1,500.00.
"""

from itertools import permutations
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
from tamal_pos_core.moved_sales import Receipts
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of, table_cash_of

REGISTER_1, PHONE, REGISTER_2 = UUID(int=20), UUID(int=21), UUID(int=22)
A = shift(1)  # register 1
B = shift(2, device_id=REGISTER_2, opened_at=at(5))  # register 2, open from 5


def _cash_then_card(n: int, amount: int, tip: int, back_on: UUID | None) -> p.Order:
    """Pedro's cash at the table (`amount` + `tip`) on table `n`; with `back_on`, a manager
    reversed it on that device at 40 and the bill was charged by card for the same at 45."""
    pay = payment(n, amount, method="cash", t=10 + n, device=1, tip=tip, shift_id=A.id)
    back = None
    if back_on is not None:
        back = reversal(40 + n, by=MANAGER, authorized_by=MANAGER, device_id=back_on)
    pays = [pay.model_copy(update={"created_by": WAITER, "at_table": True, "reversal": back})]
    if back_on is not None:
        card = payment(n, amount, method="card", t=45 + n, device=2, tip=tip, shift_id=A.id)
        pays.append(card.model_copy(update={"created_by": WAITER}))
    doc = order([line(n, amount)], payments=pays, id=uid(9, n), folio=f"A-{n:04d}")
    closing = event(n, "closed", t=50 + n, device=1)
    return edit(doc, 50 + n, status=p.OrderStatus.closed, closed_at=at(50 + n), events=[closing])


def _receipt(amount: int, covers: list[UUID], t: float = 30) -> p.CashMovement:
    return cash(
        1, amount, shift_id=A.id, t=t, kind=p.CashMovementKind.cash_in,
        reason_code="waiter_hand_in", from_staff_id=WAITER, covers_payment_ids=covers,
        created_by=CASHIER, device_id=REGISTER_1,
    )  # fmt: skip


def _pay(n: int) -> UUID:
    return uid(6, n, 1)


def _corte(
    one: p.Shift, orders: list[p.Order], moves: list[p.CashMovement]
) -> tuple[int, int, int, int]:
    """(Pedro's "Por entregar", what he handed over of reverted cash, what was received from him,
    the drawer's expected cash), as the server's corte says them; its sum is the tablet's too."""
    report = shift_report(one, orders, moves, location_name="Centro", names={}, shifts=[A, B])
    assert report.expected_cash == expected_cash_of(one, orders, moves, shifts=[A, B])
    his = [h for h in report.hand_ins if h.staff_id == WAITER]
    if not his:
        return 0, 0, 0, report.expected_cash
    return his[0].pending or 0, his[0].reverted, his[0].received, report.expected_cash


def test_round_51_cash_changed_to_card_leaves_nothing_to_hand_over() -> None:
    # 140.00 + 14.00 tip, 45.00 + 4.50 tip and 45.00 in cash, each reversed on the register by
    # the manager and charged by card: Pedro holds none of it, so "Por entregar" is 0, nothing is
    # out of the drawer (1,500.00) and "Recibir" has nothing to cover. Before #1824: 230.00 and
    # the drawer 1,500.00 - 230.00.
    sales = [
        _cash_then_card(2, 14000, 1400, REGISTER_1),
        _cash_then_card(3, 4500, 450, REGISTER_1),
        _cash_then_card(5, 4500, 0, REGISTER_1),
    ]
    assert _corte(A, sales, []) == (0, 0, 0, 150000)
    cash_ = table_cash_of(A, sales, [], shifts=[A, B])
    assert all(row.pending == 0 and row.uncovered == () for row in cash_.by_person.values())
    assert cash_.taken_back == 0
    report = shift_report(A, sales, [], location_name="Centro", names={}, shifts=[A, B])
    by = {m.method: m.amount for m in report.by_method}
    assert by == {p.PaymentMethod.card: 23000}
    # a new cash sale of his still counts: only the reverted ones leave
    kept = _cash_then_card(7, 3000, 0, None)
    assert _corte(A, [*sales, kept], []) == (3000, 0, 0, 150000)


def test_a_revert_after_recibir_is_the_receiving_drawers_and_is_listed() -> None:
    # the cashier received Pedro's 230.00 (naming the payment) at 30, then it was reversed at 40:
    # the drawer holds that cash and gives it back (1,500.00 + 230.00 - 230.00); he owes nothing,
    # and the corte says he handed over 230.00 of a reverted payment
    sale = _cash_then_card(1, 23000, 0, REGISTER_1)
    got = _receipt(23000, [_pay(1)])
    assert _corte(A, [sale], [got]) == (0, 23000, 23000, 150000)


def test_part_received_part_held_when_both_are_reverted() -> None:
    # 100.00 received, 50.00 still held; both reversed: 0 to hand over, 100.00 listed as handed
    # over of reverted cash, the drawer gives the 100.00 back (1,500.00)
    first = _cash_then_card(1, 10000, 0, REGISTER_1)
    second = _cash_then_card(2, 5000, 0, REGISTER_1)
    got = _receipt(10000, [_pay(1)])
    assert _corte(A, [first, second], [got]) == (0, 10000, 10000, 150000)


def test_cash_received_in_another_open_drawer_is_given_back_by_that_drawer() -> None:
    # register 2 (shift B) received Pedro's 230.00 charged into A (#1511), then it was reversed
    # on his phone: B holds it and gives it back (1,500.00 + 230.00 - 230.00) and its corte
    # lists it; A owes nothing and expects its float. Before #1824 B expected 1,730.00.
    sale = _cash_then_card(1, 23000, 0, PHONE)
    there = cash(
        2, 23000, shift_id=B.id, t=30, kind=p.CashMovementKind.cash_in, device_id=REGISTER_2,
        reason_code="waiter_hand_in", from_staff_id=WAITER, from_shift_id=A.id,
        covers_payment_ids=[_pay(1)], created_by=CASHIER,
    )  # fmt: skip
    assert _corte(A, [sale], [there]) == (0, 0, 0, 150000)
    assert _corte(B, [sale], [there]) == (0, 23000, 0, 150000)
    # reversed after A closed, it stays in the money A counted: still received in B, kept there
    closed = A.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(35, by=CASHIER)}
    )
    report = shift_report(B, [sale], [there], location_name="Centro", names={}, shifts=[closed, B])
    assert report.expected_cash == 173000


def _there(amount: int, who: UUID = WAITER) -> p.CashMovement:
    """Register 2's receipt (shift B) of Pedro's payment on table 1 charged into A (#1511)."""
    return cash(
        2, amount, shift_id=B.id, t=30, kind=p.CashMovementKind.cash_in, device_id=REGISTER_2,
        reason_code="waiter_hand_in", from_staff_id=who, from_shift_id=A.id,
        covers_payment_ids=[_pay(1)], created_by=CASHIER,
    )  # fmt: skip


def test_review_1_a_receipt_naming_another_person_gives_nothing_back() -> None:
    # security review round 1: B's 0.01 receipt names Pedro's 230.00 payment but the manager:
    # B received none of his cash, so it gives nothing back (1,500.00 + 0.01)
    sale = _cash_then_card(1, 23000, 0, PHONE)
    forged = _there(1, who=MANAGER)
    assert _corte(B, [sale], [forged]) == (0, 0, 0, 150001)


def test_review_1_another_drawer_gives_back_only_what_it_took_in() -> None:
    # security review round 1: B received 1.00 of Pedro's 230.00 (a short receipt), then it was
    # reversed: B gives back the 1.00, never 230.00 (1,500.00 + 1.00 - 1.00)
    sale = _cash_then_card(1, 23000, 0, PHONE)
    assert _corte(B, [sale], [_there(100)]) == (0, 100, 0, 150000)
    # and a second hand-in of a payment A's own drawer already received: B gives back at most
    # what its receipt took in (0.01), A gives back the 230.00 it received
    own = _receipt(23000, [_pay(1)])
    second = _there(1)
    assert _corte(B, [sale], [own, second]) == (0, 1, 0, 150000)
    assert _corte(A, [sale], [own, second]) == (0, 23000, 23000, 150000)


def test_review_1_a_reversal_after_the_receiving_drawers_close_stays_counted() -> None:
    # skeptic review round 1: B received Pedro's 230.00 and closed at 35 counting it; the
    # reversal came at 41: B's close counted that cash, so it stays (1,500.00 + 230.00)
    sale = _cash_then_card(1, 23000, 0, PHONE)
    closed_b = B.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(35, by=CASHIER)}
    )
    report = shift_report(
        closed_b, [sale], [_there(23000)], location_name="Centro", names={}, shifts=[A, closed_b]
    )
    assert report.expected_cash == 173000
    assert [h for h in report.hand_ins if h.staff_id == WAITER] == []


def test_review_2_a_short_receipt_leaves_her_nothing_to_hand_over() -> None:
    # review round 2: B received 1.00 of Pedro's 230.00, then it was reversed: B gives back the
    # 1.00 and the guest got the other 229.00 from his hand, so A asks him for nothing
    sale = _cash_then_card(1, 23000, 0, PHONE)
    assert _corte(A, [sale], [_there(100)]) == (0, 0, 0, 150000)
    # his own drawer the same: A received 1.00 of it and gives back the 1.00, never 230.00
    # (1,500.00 + 1.00 - 1.00), and he owes nothing
    assert _corte(A, [sale], [_receipt(100, [_pay(1)])]) == (0, 100, 100, 150000)
    # a live payment next to it, both in one 1.00 receipt: what it took in goes to the live one
    # first (security review round 3), so the drawer keeps the 1.00 and he owes 29.00 more
    kept = _cash_then_card(7, 3000, 0, None)
    both = _receipt(100, [_pay(1), _pay(7)])
    assert _corte(A, [sale, kept], [both]) == (2900, 0, 100, 150100)


def test_review_3_a_receipt_of_live_cash_alone_is_never_given_back() -> None:
    # skeptic review round 3: one receipt took 1.00 naming Pedro's 230.00 (reversed since),
    # another 30.00 naming only his live 30.00. His own drawer gives back the 1.00 and keeps the
    # 30.00 (1,500.00 + 31.00 - 1.00), and he owes nothing
    sale, kept = _cash_then_card(1, 23000, 0, PHONE), _cash_then_card(7, 3000, 0, None)
    short = _receipt(100, [_pay(1)])
    full = _receipt(3000, [_pay(7)]).model_copy(update={"id": uid(5, 93)})
    assert _corte(A, [sale, kept], [short, full]) == (0, 100, 3100, 153000)
    # the same two receipts in register 2's open shift: A asks him for nothing, and B gives
    # back only the 1.00 (1,500.00 + 31.00 - 1.00)
    there = [_there(100), _there(3000).model_copy(update={"covers_payment_ids": [_pay(7)]})]
    there[1] = there[1].model_copy(update={"id": uid(5, 92)})
    assert _corte(A, [sale, kept], there) == (0, 0, 0, 150000)
    assert _corte(B, [sale, kept], there)[3] == 153000


def test_review_3_naming_a_reversed_payment_never_moves_live_cash() -> None:
    # security review round 3: Pedro's 230.00 was reversed at 20 (he paid the guest back from his
    # hand); at 30 he hands register 2 the 30.00 of his live sale, and its receipt names both
    # payments: register 2 keeps the 30.00 (1,500.00 + 30.00) and gives nothing back, and A
    # asks him for nothing
    early = _cash_then_card(1, 23000, 0, PHONE)
    first = early.payments[0].model_copy(
        update={"reversal": reversal(20, by=MANAGER, authorized_by=MANAGER, device_id=PHONE)}
    )
    sale = early.model_copy(update={"payments": [first, *early.payments[1:]]})
    kept = _cash_then_card(7, 3000, 0, None)
    both = _there(3000).model_copy(update={"covers_payment_ids": [_pay(1), _pay(7)]})
    assert _corte(B, [sale, kept], [both]) == (0, 0, 0, 153000)
    assert _corte(A, [sale, kept], [both]) == (0, 0, 0, 150000)
    # a receipt made after the reversal that names it alone gives nothing back either: that
    # 30.00 was live cash
    alone = _there(3000)
    assert _corte(B, [sale, kept], [alone]) == (0, 0, 0, 153000)


def test_review_2_a_reversal_stored_after_the_receiving_close_never_lowers_it() -> None:
    # review round 2: B closed at 35 counting Pedro's 230.00; a reversal dated 34 by an offline
    # phone reached the server after B's close: B's stored close stands (1,500.00 + 230.00)
    sale = _cash_then_card(1, 23000, 0, PHONE)
    early = sale.payments[0].model_copy(
        update={"reversal": reversal(34, by=MANAGER, authorized_by=MANAGER, device_id=PHONE)}
    )
    backdated = sale.model_copy(update={"payments": [early, *sale.payments[1:]]})
    closed_b = B.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(35, by=CASHIER)}
    )
    moves = [_there(23000)]
    stored = Receipts(
        payments={}, events={}, shifts={}, closes={B.id: at(36)}, reversals={early.id: at(50)}
    )
    late = shift_report(
        closed_b, [backdated], moves, location_name="Centro", names={}, shifts=[A, closed_b],
        receipts=stored,
    )  # fmt: skip
    assert late.expected_cash == 173000
    # stored before the close: dated inside it, so B gave it back (1,500.00)
    on_time = Receipts(
        payments={}, events={}, shifts={}, closes={B.id: at(36)}, reversals={early.id: at(34)}
    )
    kept = shift_report(
        closed_b, [backdated], moves, location_name="Centro", names={}, shifts=[A, closed_b],
        receipts=on_time,
    )  # fmt: skip
    assert kept.expected_cash == 150000


def test_any_order_of_arrival_and_any_device_ends_the_same() -> None:
    # the reversal made on the register, on Pedro's phone or on register 2 (with its own open
    # shift) moves no money: A and B read the same whichever device, in any order of documents
    for device in (REGISTER_1, PHONE, REGISTER_2):
        held = [_cash_then_card(2, 14000, 1400, device), _cash_then_card(3, 4500, 450, device)]
        given = [_cash_then_card(4, 6000, 0, device)]
        got = [_receipt(6000, [_pay(4)])]
        for orders in permutations([*held, *given]):
            assert _corte(A, list(orders), got) == (0, 6000, 6000, 150000), device
            assert _corte(B, list(orders), got)[3] == 150000, device


def _fix(n: int, of: p.CashMovement, amount: int, t: float, **fields: object) -> p.CashMovement:
    """A correction of `of` in `of`'s shift."""
    return cash(
        n, amount, shift_id=of.shift_id, t=t, kind=p.CashMovementKind.correction,
        reason_code="counted_wrong", corrects_id=of.id, device_id=of.device_id, **fields,
    )  # fmt: skip


def test_review_4_a_held_correction_already_out_of_the_drawer_is_not_given_back_again() -> None:
    # security review round 4: B received Pedro's 230.00 at 30, then wrote a -230.00 correction of
    # it without the permission (held: B's drawer counts it, A does not). The reversal at 41 then
    # gives nothing more back: B expects 1,500.00 + 230.00 - 230.00 (before: a further -230.00)
    sale = _cash_then_card(1, 23000, 0, PHONE)
    got = _there(23000)
    held = _fix(20, got, -23000, 31, flags=[p.SyncFlag.permission_missing])
    corte = _corte(B, [sale], [got, held])
    assert (corte[1], corte[3]) == (0, 150000)


def test_review_4_a_receipts_total_follows_its_chain_of_corrections() -> None:
    # security review round 4: one 100.00 receipt names Pedro's live 100.00 and his 100.00
    # reversed at 41; +100.00 corrects it and -100.00 corrects that correction, so it took in
    # 100.00 (as the expected cash counts it), all the live payment's: nothing is given back
    sale, kept = _cash_then_card(1, 10000, 0, PHONE), _cash_then_card(7, 10000, 0, None)
    there = _there(10000).model_copy(update={"covers_payment_ids": [_pay(1), _pay(7)]})
    up = _fix(21, there, 10000, 31)
    down = _fix(22, up, -10000, 32)
    corte = _corte(B, [sale, kept], [there, up, down])
    assert (corte[1], corte[3]) == (0, 160000)  # before: 100.00 given back, 1,500.00


def test_review_5_a_receipt_corrected_below_zero_counts_as_its_corrections_say() -> None:
    # skeptic review round 5: 230.00 and 100.00 receipts of Pedro's two payments; two devices
    # each took 140.00 off the first (it stands at -50.00); both payments were reversed since.
    # His receipts took in 50.00 in all, so the drawer gives back 50.00 and expects 1,500.00 +
    # 330.00 - 280.00 - 50.00, and he owes nothing (before: 100.00 given back and 50.00 owed)
    one, two = _cash_then_card(1, 23000, 0, PHONE), _cash_then_card(2, 10000, 0, PHONE)
    first = _receipt(23000, [_pay(1)])
    second = _receipt(10000, [_pay(2)]).model_copy(update={"id": uid(5, 50)})
    fixes = [_fix(25, first, -14000, 31), _fix(26, first, -14000, 32)]
    assert _corte(A, [one, two], [first, second, *fixes]) == (0, 5000, 5000, 150000)


def test_review_4_an_own_receipts_total_follows_its_chain_of_corrections() -> None:
    # the same in Pedro's own drawer: it keeps the 100.00 and he owes nothing
    sale, kept = _cash_then_card(1, 10000, 0, PHONE), _cash_then_card(7, 10000, 0, None)
    here = _receipt(10000, [_pay(1), _pay(7)])
    up_here = _fix(23, here, 10000, 31)
    down_here = _fix(24, up_here, -10000, 32)
    assert _corte(A, [sale, kept], [here, up_here, down_here]) == (0, 0, 10000, 160000)
