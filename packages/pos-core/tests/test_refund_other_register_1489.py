"""#1489 (proposed, recommended default): a waiter's cash at the table refunded on ANOTHER register.

A location runs two registers, each with its own open shift. Pedro's cash at the table is charged
into shift `A` (register 1, device id 20). Before "Recibir", the cashier of register 2 (device id
22, shift `B`) refunds it from her drawer: `B` paid the refund, so it comes out of `B`'s expected
cash, never `A`'s, and Pedro still has what he took (it stays his to hand over in `A`).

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


def test_a_refund_on_another_register_before_recibir_comes_out_of_that_drawer() -> None:
    # the issue's case: register 2's cashier refunds Pedro's 100.00 from her drawer. A expects
    # its float (Pedro's cash was never in it); B expects 1,500.00 - 100.00; Pedro still has 100.00
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    assert _cortes([refunded], []) == (10000, 150000, 140000)
    # he hands it over in A: A holds it (1,500.00 + 100.00), B still paid the refund
    got = _receipt(1, 10000, [_pay_id(1)], t=50)
    assert _cortes([refunded], [got]) == (0, 160000, 140000)


def test_a_received_payment_refunded_on_another_register_is_that_drawers_refund() -> None:
    # A received Pedro's 100.00 first; register 2 refunds it: A keeps the 100.00 it received,
    # B paid the refund (1,500.00 - 100.00); Pedro owes nothing
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    got = _receipt(1, 10000, [_pay_id(1)], t=30)
    assert _cortes([refunded], [got]) == (0, 160000, 140000)


def test_only_a_refund_while_that_registers_shift_was_open_is_its_drawers() -> None:
    # 100.00 refunded on register 2 at 3, before B opened (at 5): nobody's drawer paid it, so
    # Pedro paid it back himself, as before; 50.00 refunded there at 40, while B was open: B's.
    # Pedro still has the 50.00; B expects 1,500.00 - 50.00
    early = _paid(1, 10000, _back(3, REGISTER_2))
    later = _paid(2, 5000, _back(40, REGISTER_2))
    assert _cortes([early, later], []) == (5000, 150000, 145000)


def test_one_she_undoes_herself_on_another_register_never_left_her_hand() -> None:
    # Pedro, signed in on register 2, undoes his own 100.00 (no money moved); the cashier there
    # refunds his 50.00 (her drawer's): only the 50.00 comes out of B, and he still has the 50.00
    undone = _paid(1, 10000, _back(40, REGISTER_2, by=WAITER))
    refunded = _paid(2, 5000, _back(41, REGISTER_2))
    assert _cortes([undone, refunded], []) == (5000, 150000, 145000)


def test_a_refund_after_the_payments_shift_closed_stays_in_what_it_counted() -> None:
    # A closed at 100 leaving Pedro's 100.00 with him (counted, as any refund after a close:
    # contract 5.5 rule 3); register 2 refunds his 50.00 at 40 while A was still open: B's drawer
    # paid that one. A refund on register 2 after A's close (his 100.00, at 150) changes no corte
    closed = A.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(100, by=CASHIER)}
    )
    after = _paid(1, 10000, _back(150, REGISTER_2))
    before = _paid(2, 5000, _back(40, REGISTER_2))
    pending, _, in_b = _cortes([after, before], [], [closed, B])
    assert (pending, in_b) == (15000, 145000)


def test_another_locations_register_never_pays_it() -> None:
    # a register of another location with an open shift is no drawer of this one: Pedro paid
    # it back himself (as before), and the only refund B paid is the 50.00 on register 2
    there = shift(3, device_id=UUID(int=23), location_id=UUID(int=2))
    elsewhere = _paid(1, 10000, _back(40, UUID(int=23)))
    refunded = _paid(2, 5000, _back(41, REGISTER_2))
    assert _cortes([elsewhere, refunded], [], [A, B, there]) == (5000, 150000, 145000)


def test_the_snapshot_carries_the_closed_shift_that_paid_the_refund() -> None:
    # B closed since: a tablet that downloads a snapshot needs it to read the refund as B's
    closed_b = B.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(60, by=CASHIER)}
    )
    refunded = _paid(1, 10000, _back(40, REGISTER_2))
    assert [s.id for s in payment_shifts([refunded], [A, closed_b])] == [closed_b.id]
