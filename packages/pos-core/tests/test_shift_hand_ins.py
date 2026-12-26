"""#1250 (contract v0.79.0), changed by #1449 (v0.89.0, proposed, default "entrega-caja"):
cash a waiter took at the table (`Payment.at_table`) belongs to the cashier's open shift once she
hands it over. Until then the corte lists it as a hand-in line naming the waiter, it is in no
`expected_cash` and so in no shortage; the cashier's "Recibir" (a `cash_in` with `from_staff_id`)
moves it into the drawer's count and into the line's `received`.

Every number is worked out by hand in the comments.
"""

from uuid import UUID

from pos_documents import (
    CASHIER,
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
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX as MAX
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of, received_from

OPEN = shift(1)  # opened by the cashier on device 0 (id 20), float 1,500.00
PHONE = 1  # a waiter's phone: device id 21


def _report(orders: list[p.Order], moves: list[p.CashMovement] | None = None) -> p.ShiftReport:
    return shift_report(OPEN, orders, moves or [], location_name="Centro", names={}, shifts=[OPEN])


def _paid(
    i: int,
    amount: int,
    *,
    by: UUID = WAITER,
    device: int = PHONE,
    method: str = "cash",
    tip: int = 0,
    reversed_: bool = False,
    table: bool = True,
) -> p.Order:
    pay = payment(i, amount, method=method, tip=tip, t=10 + i, device=device, shift_id=OPEN.id)
    pay = pay.model_copy(update={"created_by": by, "at_table": table})
    if reversed_:
        pay = pay.model_copy(update={"reversal": reversal(11 + i, by=CASHIER)})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=11 + i, device=device)
    return edit(doc, 11 + i, status=p.OrderStatus.closed, closed_at=at(11 + i), events=[closing])


def _received(n: int, amount: int, who: UUID = WAITER, *, t: float = 30) -> p.CashMovement:
    return p.CashMovement(
        id=uid(7, n),
        shift_id=OPEN.id,
        kind=p.CashMovementKind.cash_in,
        amount=amount,
        reason_code="waiter_hand_in",
        from_staff_id=who,
        created_at=at(t),
        created_by=CASHIER,
        device_id=UUID(int=20),
    )


def test_cash_a_waiter_took_at_the_table_is_a_hand_in_naming_her() -> None:
    # two cash payments of 300.00 and 120.00 (tip 20.00 on the second): 420.00 and 20.00 tips;
    # #1576: she keeps her 20.00 of tips, so 420.00 is pending
    report = _report([_paid(1, 30000), _paid(2, 12000, tip=2000)])
    assert report.hand_ins == [
        p.HandIn(staff_id=WAITER, count=2, amount=42000, tips=2000, received=0, pending=42000)
    ]
    assert report.hand_ins_omitted == 0
    # it is a sale and in the by-method line, but not in the drawer: only the float is expected
    assert report.by_method[0].amount == 42000
    assert report.expected_cash == 150000


def test_the_blind_round_10_close_is_no_shortage() -> None:
    # Ana charges 130.00 in cash on the cashier's own tablet (device 0); Beto counts the
    # 500.00 float that really is in the drawer: expected 500.00, difference 0 (was -130.00)
    paid = _paid(1, 13000, device=0)
    closed = shift(1, close=shift_close(40, 50000), opening_float=50000)
    report = shift_report(closed, [paid], [], location_name="Centro", names={}, shifts=[closed])
    assert report.expected_cash == 50000
    assert report.difference == 0
    assert [(h.staff_id, h.amount) for h in report.hand_ins] == [(WAITER, 13000)]


def test_receiving_it_moves_it_into_the_drawer_count() -> None:
    # 130.00 handed over: expected 1,500.00 + 130.00 = 1,630.00; the line says 130.00 received
    report = _report([_paid(1, 13000)], [_received(1, 13000)])
    assert report.expected_cash == 163000
    assert [(h.amount, h.received) for h in report.hand_ins] == [(13000, 13000)]


def test_a_part_received_leaves_the_rest_to_hand_over() -> None:
    report = _report([_paid(1, 13000)], [_received(1, 5000)])
    assert report.expected_cash == 155000
    (hand,) = report.hand_ins
    assert hand.amount + hand.tips - hand.received == 8000


def test_a_correction_of_a_receipt_changes_what_was_received() -> None:
    wrong = _received(1, 13000)
    fix = p.CashMovement(
        id=uid(7, 2),
        shift_id=OPEN.id,
        kind=p.CashMovementKind.correction,
        amount=-3000,  # the signed effect: only 100.00 came in
        reason_code="typo",
        corrects_id=wrong.id,
        created_at=at(31),
        created_by=CASHIER,
        device_id=UUID(int=20),
    )
    assert received_from(OPEN.id, [wrong, fix]) == {WAITER: 10000}
    report = _report([_paid(1, 13000)], [wrong, fix])
    assert report.expected_cash == 150000 + 10000
    assert [h.received for h in report.hand_ins] == [10000]


def test_a_cash_in_with_no_waiter_is_no_receipt() -> None:
    plain = _received(1, 4000).model_copy(update={"from_staff_id": None})
    assert received_from(OPEN.id, [plain]) == {}
    assert expected_cash_of(OPEN, [], [plain], shifts=[OPEN]) == 154000


def test_the_cashier_own_cash_and_cash_not_marked_at_the_table_is_no_hand_in() -> None:
    report = _report(
        [_paid(1, 30000, by=CASHIER, table=False), _paid(2, 12000, by=WAITER, table=False)]
    )
    assert report.hand_ins == []
    assert report.expected_cash == 150000 + 42000  # plain drawer cash, as before


def test_a_card_payment_or_a_reversed_payment_is_no_hand_in() -> None:
    report = _report([_paid(1, 30000, method="card"), _paid(2, 12000, reversed_=True)])
    assert report.hand_ins == []
    assert report.expected_cash == 150000  # the reversed one left the money too


def test_each_waiter_has_one_line_in_staff_id_order() -> None:
    other = UUID(int=5)  # sorts before WAITER (11)
    report = _report([_paid(1, 1000), _paid(2, 2000, by=other), _paid(3, 3000)])
    assert [(h.staff_id, h.count, h.amount) for h in report.hand_ins] == [
        (other, 1, 2000),
        (WAITER, 2, 4000),
    ]


def test_the_waiters_name_is_in_the_reports_names() -> None:
    report = shift_report(
        OPEN,
        [_paid(1, 1000)],
        [],
        location_name="Centro",
        names={WAITER: "Ana", CASHIER: "Beto"},
        shifts=[OPEN],
    )
    assert report.staff_names[WAITER] == "Ana"


def test_the_list_is_capped_and_the_money_still_counts_every_payment() -> None:
    extra = 3
    people = [UUID(int=1000 + n) for n in range(MAX + extra)]
    # person n hands in (n + 1) x 1.00: the biggest keep their line
    orders = [_paid(n + 1, 100 * (n + 1), by=who) for n, who in enumerate(people)]
    report = _report(orders)
    assert len(report.hand_ins) == MAX
    assert report.hand_ins_omitted == extra
    assert people[0] not in {h.staff_id for h in report.hand_ins}
    assert report.by_method[0].count == MAX + extra


def test_a_refund_after_the_receipt_takes_the_cash_back_out_of_the_expected_cash() -> None:
    """Review of #1449: the cashier received 300.00, then the sale was refunded out of the
    drawer: the drawer expects the float again, not 300.00 more."""
    moves = [_received(1, 30000)]
    assert _report([_paid(1, 30000)], moves).expected_cash == 180000
    refunded = _report([_paid(1, 30000, reversed_=True)], moves)
    assert refunded.expected_cash == 150000


def test_a_receipt_above_what_she_took_is_kept_out_of_the_expected_cash() -> None:
    report = _report([_paid(1, 30000)], [_received(1, 50000)])
    assert report.expected_cash == 180000  # the 200.00 above her cash is not in the drawer


def test_a_hand_in_refunded_after_the_close_stays_a_hand_in_line() -> None:
    """#1433: Pedro took 120.00 at the table before the close (at 100) and it was refunded after
    it (at 150). The closed shift keeps the money its cashier counted (contract 5.5 rule 3), so
    the 120.00 is still in `by_method` and still his line to hand over."""
    closed = OPEN.model_copy(
        update={"status": p.ShiftStatus.closed, "close": shift_close(100, by=CASHIER)}
    )
    taken = _paid(1, 12000)
    pay = taken.payments[0].model_copy(update={"reversal": reversal(150, by=CASHIER)})
    taken = taken.model_copy(update={"payments": [pay]})
    report = shift_report(closed, [taken], [], location_name="Centro", names={}, shifts=[closed])
    assert [(m.method, m.amount) for m in report.by_method] == [(p.PaymentMethod.cash, 12000)]
    assert [(h.staff_id, h.count, h.amount, h.pending) for h in report.hand_ins] == [
        (WAITER, 1, 12000, 12000)
    ]
