"""Review R2-M1 of #377 (contract v0.10): a payment that names a shift and was taken after its
close is in the drawer of the register then, in centavos.

A drawer stays its shift's until the next shift opens on that register (`Shift.device_id`). So a
payment taken after its shift's close is in the money of the shift of that location opened on
the same register and open when it was taken (the latest opened, then the lowest id); with
none, it stays in the closed shift's money. Either way the closed shift's `after_close` lists it
(`drawer_shift_id` says whose money it is in), and the next shift's `paid_into_closed` lists it.

Every number is worked out by hand in the comments.
"""

import datetime as dt
from uuid import UUID

from pos_documents import (
    MANAGER,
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
from tamal_pos_core.shift_report import sale_shift_id, shift_report
from tamal_pos_core.shifts import counted, drawer_of, expected_cash_of, orders_of_open_shifts

DEV1 = UUID(int=21)
A = shift(1, close=shift_close(30, counted=150000))  # device 0, open from 0, counted at 30
A2 = shift(2, opened_at=at(31))  # device 0, the register's next drawer, from 31


def _report(s: p.Shift, orders: list[p.Order], shifts: list[p.Shift]) -> p.ShiftReport:
    return shift_report(s, orders, [], location_name="Centro", names={}, shifts=shifts)


def _closed(doc: p.Order, t: float, device: int) -> p.Order:
    closing = event(50 + int(t), "closed", t=t, device=device)
    return edit(doc, t, status=p.OrderStatus.closed, closed_at=at(t), events=[*doc.events, closing])


def _late(t: float = 35, device: int = 1, into: p.Shift = A) -> p.Order:
    """30.00 cash into `into` at `t` on `device` (a waiter tablet that has not pulled the
    close), closed a second later."""
    pay = payment(1, 3000, method="cash", t=t, device=device, shift_id=into.id)
    return _closed(order([line(1, 3000)], payments=[pay]), t + 1, device)


def _row(o: p.Order, drawer: UUID | None, t: float = 35) -> p.AfterClose:
    return p.AfterClose(
        kind=p.AfterCloseKind.paid, at=at(t), order_id=o.id, folio=o.folio,
        payment_id=o.payments[0].id, amount=3000, shift_id=A.id, drawer_shift_id=drawer,
    )  # fmt: skip


def test_cash_taken_into_a_closed_shift_is_in_the_registers_next_drawer() -> None:
    late = _late()
    assert drawer_of(late.payments[0], [A, A2]) == A2.id
    assert sale_shift_id(late, [A, A2]) == A.id  # the sale stays where it was paid
    a = _report(A, [late], [A, A2])
    # A's money is what its cashier counted: 150000, no difference
    assert (a.expected_cash, a.difference, a.by_method) == (150000, 0, [])
    assert (a.net_sales, a.sales_paid_elsewhere, a.paid_not_in_sales) == (3000, 3000, 0)
    assert a.after_close[0] == _row(late, A2.id)
    # the register's drawer is now A2's: the 30.00 is in its expected cash, and listed
    a2 = _report(A2, [late], [A, A2])
    assert (a2.expected_cash, a2.paid_not_in_sales, a2.net_sales) == (153000, 3000, 0)
    assert a2.by_method == [
        p.MethodTotal(method=p.PaymentMethod.cash, count=1, amount=3000, tips=0)
    ]
    assert a2.paid_into_closed == [_row(late, A2.id)]
    assert a.paid_into_closed == []
    # the probe: A2's cashier counts exactly what is in the drawer, and is not 30.00 over
    counted = A2.model_copy(
        update={"close": shift_close(60, counted=153000), "status": p.ShiftStatus.closed}
    )
    closed = _report(counted, [late], [A, counted])
    assert (closed.expected_cash, closed.difference) == (153000, 0)
    assert closed.after_close == []  # taken while A2 was open
    # the register's day: both drawers' expected cash is the two floats and the cash taken
    assert a.expected_cash + a2.expected_cash == 150000 + 150000 + 3000


def test_a_tablet_that_starts_in_a2_holds_the_late_payment() -> None:
    """The snapshot's `shift_orders` carries an order paid into a closed shift whose cash is
    in an open shift's drawer, so the tablet's expected cash is the server's."""
    late = _late()
    sent = orders_of_open_shifts([late], [A, A2])
    assert [o.id for o in sent] == [late.id]
    assert expected_cash_of(A2, sent, [], shifts=[A, A2]) == 153000
    assert orders_of_open_shifts([late], [A]) == []  # A2 not open yet: no open drawer has it


def test_with_no_next_shift_the_cash_stays_in_the_closed_shift_and_is_listed() -> None:
    late = _late()
    assert drawer_of(late.payments[0], [A]) == A.id
    a = _report(A, [late], [A])
    # in A's money (round-1 option b): its difference changes by exactly the listed row
    assert (a.expected_cash, a.difference, a.sales_paid_elsewhere) == (153000, -3000, 0)
    assert a.after_close[0] == _row(late, A.id)
    # since #410 (ERMO, 2026-12-10) a shift opened on the register after the payment takes it:
    # the cash is handed in to the next drawer (`test_shift_drawer_open_days.py`)
    later = shift(3, opened_at=at(40))
    assert drawer_of(late.payments[0], [A, later]) == later.id
    assert _report(later, [late], [A, later]).expected_cash == 153000
    # nor does a shift of another register open at the time
    other = shift(4, device_id=DEV1, opened_at=at(31))
    assert drawer_of(late.payments[0], [A, other]) == A.id


def test_a_late_payment_given_back_is_in_no_drawer() -> None:
    """Taken after the close and reversed: neither the cash nor its refund was counted."""
    late = _late()
    gone = edit(late, 37, payments=[late.payments[0].model_copy(update={"reversal": reversal(37)})])
    a = _report(A, [gone], [A])
    assert (a.expected_cash, a.difference) == (150000, 0)
    assert [c.kind for c in a.after_close] == [
        p.AfterCloseKind.paid, p.AfterCloseKind.closed, p.AfterCloseKind.refunded,
    ]  # fmt: skip
    assert _report(A2, [gone], [A, A2]).expected_cash == 150000


def test_the_registers_own_drawer_after_another_tablets_earliest_close() -> None:
    """Another tablet pushes an early close of A at 20; the earliest close is kept and A is
    held. Device 0 still takes 30.00 cash into A at 25 and counts 1,530.00 at 30; a manager
    resolves the hold with that count."""
    early = shift_close(20, counted=150000, by=MANAGER)
    held = shift(1, close=early, flags=[p.SyncFlag.sync_conflict])
    own = _late(t=25, device=0, into=held)
    a = _report(held, [own], [held])
    assert a.expected_cash == 153000  # the register's drawer is still A's
    assert a.after_close[0] == _row(own, held.id, t=25)
    resolved = held.model_copy(
        update={
            "resolution": p.ShiftResolution(
                at=at(100), by=MANAGER, opening_float=150000, counted_cash=153000
            )
        }
    )
    assert _report(resolved, [own], [resolved]).difference == 0


def test_a_recount_after_a_late_payment_into_the_registers_own_drawer() -> None:
    """A counted at 30; the register takes 30.00 into A at 35 (no next shift); a manager
    recounts 1,530.00 at 40. The recount and the expected cash both have it."""
    late = _late(device=0)
    recount = p.ShiftReceived(
        device_id=UUID(int=20), received_at=at(41),
        close=shift_close(40, counted=153000, by=MANAGER).model_copy(
            update={"recount_reason": "pago tarde"}
        ),
    )  # fmt: skip
    recounted = A.model_copy(update={"recount": recount})
    a = _report(recounted, [late], [recounted])
    assert (a.counted_cash, a.expected_cash, a.difference) == (153000, 153000, 0)
    assert a.after_close[0] == _row(late, A.id)


def test_two_shifts_open_on_the_register_take_the_latest_opened() -> None:
    late = _late()
    first, second = shift(5, opened_at=at(31)), shift(6, opened_at=at(33))
    assert drawer_of(late.payments[0], [A, first, second]) == second.id
    twin = shift(3, opened_at=at(33))  # opened with `second`: the lowest id
    assert twin.id == uid(8, 3) < second.id
    assert drawer_of(late.payments[0], [A, second, twin]) == twin.id


DAY = 86400.0


def _days_later(days: int, n: int = 7) -> p.Shift:
    """A shift opened on A's register `days` business days after A, at that day's 31."""
    return shift(
        n, opened_at=at(days * DAY + 31), business_date=A.business_date + dt.timedelta(days)
    )


def test_a_next_shift_more_than_two_business_days_later_is_not_the_drawer() -> None:
    """#385 (1): the server reads look for a closed shift's next drawer only up to two business
    days after it (`order_reads._SHIFT_REPORT`, `sync_read._DRAWER_ORDERS`), so the rule does
    too: otherwise the next shift's report and the closed shift's both count the cash when the
    next one loads the order another way. Past the bound the cash stays the closed shift's."""
    late3 = _late(t=3 * DAY + 35)
    d3 = _days_later(3)
    assert drawer_of(late3.payments[0], [A, d3]) == A.id
    assert counted(A, late3.payments[0], [A, d3])
    assert not counted(d3, late3.payments[0], [A, d3])
    # whichever shifts a read holds, exactly one counts it: A's report knows D3 or not
    assert _report(A, [late3], [A]).expected_cash == 153000
    assert _report(A, [late3], [A, d3]).expected_cash == 153000
    assert _report(d3, [late3], [A, d3]).expected_cash == 150000
    assert _report(d3, [late3], [A, d3]).paid_into_closed == []
    assert orders_of_open_shifts([late3], [A, d3]) == []
    # at two business days it still is the drawer
    late2 = _late(t=2 * DAY + 35)
    d2 = _days_later(2)
    assert drawer_of(late2.payments[0], [A, d2]) == d2.id
    assert _report(d2, [late2], [A, d2]).expected_cash == 153000
    assert _report(A, [late2], [A, d2]).expected_cash == 150000


def test_a_next_shift_of_an_earlier_business_date_is_not_the_drawer() -> None:
    """The reads also look only from the closed shift's own business date on."""
    late = _late()
    earlier = shift(8, opened_at=at(31), business_date=A.business_date - dt.timedelta(1))
    assert drawer_of(late.payments[0], [A, earlier]) == A.id


def test_a_closed_shift_of_the_last_date_there_is_does_not_break_the_rule() -> None:
    """A tablet can push any business date; the bound takes no date past the last one."""
    last = dt.date.max
    end = A.model_copy(update={"business_date": last})
    pay = _late().payments[0]
    assert drawer_of(pay, [end, A2.model_copy(update={"business_date": last})]) == A2.id
