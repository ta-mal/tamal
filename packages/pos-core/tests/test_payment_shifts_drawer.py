"""#408 case 2, contract v0.14: a snapshot's `payment_shifts` also holds the shift whose drawer
took a payment, when that shift is closed, so a tablet picks the server's drawer.

With two shifts open at once on one register, the later-opened one is the drawer of cash taken
into an earlier closed shift (`drawer_of`: the latest opened). If that one has since closed, the
snapshot's `open_shifts` does not hold it and no payment names it, so a tablet that starts in the
earlier-opened one put the cash in its own sum and printed 30.00 too much.

A closes at 30. B1 opens at 31 and stays open; B2 opens at 33 and closes at 60. A waiter tablet
takes 30.00 cash naming A at 35: B2's drawer (the latest opened), not B1's.
"""

from pos_documents import at, edit, event, line, order, payment, shift, shift_close

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import drawer_of, payment_shifts

A = shift(1, close=shift_close(30, counted=150000))
B1 = shift(2, opened_at=at(31))  # open, the tablet's own
B2 = shift(3, opened_at=at(33), close=shift_close(60, counted=150000))
SHIFTS = [A, B1, B2]


def _late(into: p.Shift = A, t: float = 35) -> p.Order:
    pay = payment(1, 3000, method="cash", t=t, device=1, shift_id=into.id)
    closing = event(60, "closed", t=t + 1, device=1)
    doc = order([line(1, 3000)], payments=[pay])
    return edit(
        doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1),
        events=[*doc.events, closing],
    )  # fmt: skip


def _expected(of: p.Shift, orders: list[p.Order], shifts: list[p.Shift]) -> int:
    report = shift_report(of, orders, [], location_name="Centro", names={}, shifts=shifts)
    return report.expected_cash


def test_the_closed_drawer_is_in_payment_shifts() -> None:
    late = _late()
    assert drawer_of(late.payments[0], SHIFTS) == B2.id
    assert [s.id for s in payment_shifts([late], SHIFTS)] == sorted([A.id, B2.id])


def test_the_tablet_that_starts_in_the_earlier_open_shift_prints_the_servers_sum() -> None:
    late = _late()
    server = _expected(B1, [late], SHIFTS)
    assert server == 150000  # the 30.00 is B2's: B1's drawer holds only its float
    snapshot_shifts = [B1, *payment_shifts([late], SHIFTS)]  # what a snapshot carries
    assert _expected(B1, [late], snapshot_shifts) == server


def test_an_open_drawer_is_not_listed_and_a_payment_in_time_names_only_its_shift() -> None:
    # B1 is the only drawer open at 32 (B2 opens at 33): an open shift is in `open_shifts`
    early = _late(t=32)
    assert drawer_of(early.payments[0], SHIFTS) == B1.id
    assert [s.id for s in payment_shifts([early], SHIFTS)] == [A.id]
    # a payment into a shift that is still open is no late payment: only closed shifts are named
    own = _late(into=B1, t=40)
    assert payment_shifts([own], SHIFTS) == []


def test_a_closed_drawer_past_the_bound_is_not_listed() -> None:
    far = shift(
        4, opened_at=at(34), close=shift_close(60),
        business_date=A.business_date.replace(year=A.business_date.year + 1),
    )  # fmt: skip
    late = _late()
    assert drawer_of(late.payments[0], [A, B1, far]) == B1.id
    assert far.id not in {s.id for s in payment_shifts([late], [A, B1, far])}
