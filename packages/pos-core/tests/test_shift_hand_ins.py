"""#1250 (contract v0.79.0): cash a waiter took at the table counts in the open shift of the
cashier's tablet (ERMO, 2026-12-22), and the corte lists it as a hand-in line naming the waiter.

A hand-in is a live cash payment in the shift's money that someone other than the person who
opened the shift took, on a device other than the one that opened it. It is already in
`by_method` and the expected cash: the line says whose cash it was, it moves no money.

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
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX as MAX
from tamal_pos_core.shift_report import shift_report

OPEN = shift(1)  # opened by the cashier on device 0 (id 20), float 1,500.00
PHONE = 1  # a waiter's phone: device id 21


def _report(orders: list[p.Order]) -> p.ShiftReport:
    return shift_report(OPEN, orders, [], location_name="Centro", names={}, shifts=[OPEN])


def _paid(
    i: int,
    amount: int,
    *,
    by: UUID = WAITER,
    device: int = PHONE,
    method: str = "cash",
    tip: int = 0,
    reversed_: bool = False,
) -> p.Order:
    pay = payment(i, amount, method=method, tip=tip, t=10 + i, device=device, shift_id=OPEN.id)
    pay = pay.model_copy(update={"created_by": by})
    if reversed_:
        pay = pay.model_copy(update={"reversal": reversal(11 + i, by=CASHIER)})
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=11 + i, device=device)
    return edit(doc, 11 + i, status=p.OrderStatus.closed, closed_at=at(11 + i), events=[closing])


def test_cash_a_waiter_took_on_her_phone_is_a_hand_in_naming_her() -> None:
    # two cash payments of 300.00 and 120.00 (tip 20.00 on the second): 420.00 and 20.00 tips
    report = _report([_paid(1, 30000), _paid(2, 12000, tip=2000)])
    assert report.hand_ins == [p.HandIn(staff_id=WAITER, count=2, amount=42000, tips=2000)]
    assert report.hand_ins_omitted == 0
    # no money moves: the cash is in the drawer as any cash is (1,500.00 + 420.00 + 20.00)
    assert report.expected_cash == 150000 + 42000 + 2000


def test_the_cashier_own_cash_is_no_hand_in() -> None:
    # taken by the person who opened the shift, on her phone or on the tablet
    report = _report([_paid(1, 30000, by=CASHIER), _paid(2, 12000, by=CASHIER, device=0)])
    assert report.hand_ins == []


def test_cash_another_person_took_on_the_same_tablet_is_no_hand_in() -> None:
    # a shift passed to another cashier on the same tablet: nobody handed anything in
    assert _report([_paid(1, 30000, by=WAITER, device=0)]).hand_ins == []


# TODO: #1433 a hand-in refunded after the close stays a hand-in (it stays in `by_method`).
def test_a_card_payment_or_a_reversed_payment_is_no_hand_in() -> None:
    report = _report([_paid(1, 30000, method="card"), _paid(2, 12000, reversed_=True)])
    assert report.hand_ins == []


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
