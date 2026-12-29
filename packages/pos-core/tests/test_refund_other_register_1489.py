"""#1489, replaced by #1824 (proposed, recommended default "revertido-no-se-entrega"): a waiter's
cash at the table reversed on ANOTHER register.

A location runs two registers, each with its own open shift. Pedro's cash at the table is charged
into shift `A` (register 1, device id 20). #1489 read a reversal by register 2's cashier (device
id 22, shift `B`) as paid from `B`'s drawer, with the cash still Pedro's to hand over in `A`. Since
#1824 the register a reversal is tapped on moves no money: cash no receipt covers went back to the
guest from Pedro's hand (it is his no more, and out of no drawer), and cash `A` received is in
`A`'s drawer, which gives it back.

Every number is worked out by hand in the comments. Both floats are 1,500.00.
"""

from uuid import UUID

from pos_documents import (
    CASHIER,
    MANAGER,
    WAITER,
    at,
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
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of, payment_shifts

REGISTER_1, REGISTER_2, PHONE = UUID(int=20), UUID(int=22), UUID(int=21)
A = shift(1)  # register 1, opened at 0
B = shift(2, device_id=REGISTER_2, opened_at=at(5))  # register 2, opened at 5


def _paid(i: int, amount: int, back: p.PaymentReversal | None = None) -> p.Order:
    pay = payment(i, amount, method="cash", t=10 + i, device=1, shift_id=A.id)
    pay = pay.model_copy(update={"created_by": WAITER, "at_table": True, "reversal": back})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=11 + i, device=1)
    return edit(doc, 11 + i, status=p.OrderStatus.closed, closed_at=at(11 + i), events=[closing])


def _back(t: float, device: UUID, by: UUID = CASHIER) -> p.PaymentReversal:
    return reversal(t, by=by, authorized_by=MANAGER, device_id=device)


def _receipt(n: int, amount: int, covers: list[UUID], t: float = 30) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n), shift_id=A.id, kind=p.CashMovementKind.cash_in, amount=amount,
        reason_code="waiter_hand_in", from_staff_id=WAITER, covers_payment_ids=covers,
        created_at=at(t), created_by=CASHIER, device_id=REGISTER_1,
    )  # fmt: skip


def _pay_id(i: int) -> UUID:
    return uid(6, i, 1)


def _cortes(
    orders: list[p.Order], moves: list[p.CashMovement], shifts: list[p.Shift] | None = None
) -> tuple[int, int, int]:
    """(Pedro's "Por entregar" in A, A's expected cash, B's expected cash), as the server's
    cortes say them (and its sum, which the snapshot's tablets use)."""
    held = shifts or [A, B]
    reports = [
        shift_report(one, orders, moves, location_name="Centro", names={}, shifts=held)
        for x in (A, B)
        for one in held
        if one.id == x.id
    ]
    for report in reports:
        mine = expected_cash_of(report.shift, orders, moves, shifts=held)
        assert report.expected_cash == mine
    his = [h for h in reports[0].hand_ins if h.staff_id == WAITER]
    pending = (his[0].pending or 0) if his else 0
    return pending, reports[0].expected_cash, reports[1].expected_cash


def test_a_refund_on_another_register_before_recibir_went_back_from_his_hand() -> None:
    # register 2's cashier reverses Pedro's 100.00 before "Recibir": the cash was never in a
    # drawer, so Pedro owes nothing, A expects its float and so does B (#1489 had 100.00, 1,500.00
    # and 1,400.00)
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    assert _cortes([refunded], []) == (0, 150000, 150000)
    # a receipt (an offline register's) that names it anyway put it in A, which gives it back
    got = _receipt(1, 10000, [_pay_id(1)], t=50)
    assert _cortes([refunded], [got]) == (0, 150000, 150000)


def test_a_received_payment_refunded_on_another_register_is_the_receiving_drawers() -> None:
    # A received Pedro's 100.00 first; register 2 reverses it: the cash is in A, so A gives it
    # back (1,500.00 + 100.00 - 100.00); B paid nothing; Pedro owes nothing
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    got = _receipt(1, 10000, [_pay_id(1)], t=30)
    assert _cortes([refunded], [got]) == (0, 150000, 150000)


def test_whether_that_registers_shift_was_open_changes_nothing() -> None:
    # 100.00 reversed on register 2 before B opened, 50.00 while it was open: both went back from
    # Pedro's hand
    early = _paid(1, 10000, _back(3, REGISTER_2))
    later = _paid(2, 5000, _back(40, REGISTER_2))
    assert _cortes([early, later], []) == (0, 150000, 150000)


def test_one_she_undoes_herself_on_another_register_never_left_her_hand() -> None:
    undone = _paid(1, 10000, _back(40, REGISTER_2, by=WAITER))
    refunded = _paid(2, 5000, _back(41, REGISTER_2))
    assert _cortes([undone, refunded], []) == (0, 150000, 150000)


def test_a_refund_after_the_payments_shift_closed_stays_in_what_it_counted() -> None:
    # A closed at 100 leaving Pedro's 100.00 with him; a reversal after A's close (at 150) stays
    # in the money that close counted (contract 5.5 rule 3), so it stays his line; his 50.00
    # reversed at 40, while A was open, went back from his hand. B paid nothing
    closed = A.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(100, by=CASHIER)}
    )
    after = _paid(1, 10000, _back(150, REGISTER_2))
    before = _paid(2, 5000, _back(40, REGISTER_2))
    pending, _, in_b = _cortes([after, before], [], [closed, B])
    assert (pending, in_b) == (10000, 150000)


def test_another_locations_register_never_pays_it() -> None:
    there = shift(3, device_id=UUID(int=23), location_id=UUID(int=2))
    elsewhere = _paid(1, 10000, _back(40, UUID(int=23)))
    refunded = _paid(2, 5000, _back(41, REGISTER_2))
    assert _cortes([elsewhere, refunded], [], [A, B, there]) == (0, 150000, 150000)


def test_the_snapshot_no_longer_carries_the_register_a_refund_was_made_on() -> None:
    # B closed since: no register pays back cash it did not receive, so the snapshot needs no
    # shift of register 2 to read the refund (A is open, so it is no `payment_shifts` either)
    closed_b = B.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(60, by=CASHIER)}
    )
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    assert payment_shifts([refunded], [A, closed_b]) == []
