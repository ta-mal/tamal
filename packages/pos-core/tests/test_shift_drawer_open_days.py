"""#410 (contract v0.19, ERMO's "Count open days", 2026-12-10): the register's next drawer is
looked for up to `NEXT_DRAWER_DAYS` open days after the closed shift's business date, not
calendar days. A day counts as open unless it is one of the location's normal closed weekdays
(`Location.closed_weekdays`, ISO 1 = Monday .. 7 = Sunday); the next shift's own day always
counts, since the register opened that day.

ERMO's story: Saturday's cashier counts her drawer; the restaurant is closed Sunday to Tuesday.
On Wednesday a waiter tablet that never learned of the close takes 200.00 cash into Saturday's
shift while Wednesday's shift is open. Wednesday is the next open day, so the 200.00 is in
Wednesday's drawer and Saturday's cashier is not 200.00 short.
"""

import datetime as dt
from itertools import combinations

from pos_documents import at, edit, event, line, order, payment, shift, shift_close

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import (
    NEXT_DRAWER_DAYS,
    NEXT_DRAWER_REACH,
    counted,
    drawer_of,
    expected_cash_of,
    in_drawer_reach,
    orders_of_open_shifts,
    payment_shifts,
)

DAY = 86400.0
SAT = dt.date(2026, 12, 5)  # a Saturday
SUN_TO_TUE = (1, 2, 7)  # Monday, Tuesday, Sunday
SATURDAY = shift(1, business_date=SAT, close=shift_close(30, counted=150000))


def _on(days: int, n: int = 7) -> p.Shift:
    """A shift opened on Saturday's register `days` days of business date later, that day."""
    return shift(n, opened_at=at(days * DAY + 31), business_date=SAT + dt.timedelta(days))


def _late(days: int, amount: int = 20000) -> p.Order:
    """`amount` cash into Saturday's closed shift, taken `days` days later on a waiter tablet
    (device 1) while that day's shift is open, and closed a second later."""
    t = days * DAY + 35
    pay = payment(1, amount, method="cash", t=t, device=1, shift_id=SATURDAY.id)
    doc = order([line(1, amount)], payments=[pay])
    closing = event(51, "closed", t=t + 1, device=1)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _report(s: p.Shift, orders: list[p.Order], shifts: list[p.Shift]) -> p.ShiftReport:
    return shift_report(
        s, orders, [], location_name="Centro", names={}, shifts=shifts,
        closed_weekdays=SUN_TO_TUE,
    )  # fmt: skip


def test_wednesdays_drawer_has_the_cash_taken_into_saturdays_shift() -> None:
    late, wednesday = _late(4), _on(4)
    pay = late.payments[0]
    assert drawer_of(pay, [SATURDAY, wednesday], closed_weekdays=SUN_TO_TUE) == wednesday.id
    # with no closed days it is four calendar days: past the bound, so Saturday's (before #410)
    assert drawer_of(pay, [SATURDAY, wednesday]) == SATURDAY.id
    sat = _report(SATURDAY, [late], [SATURDAY, wednesday])
    # Saturday's cashier counted 1,500.00 and is not 200.00 short
    assert (sat.expected_cash, sat.difference) == (150000, 0)
    assert [(c.kind, c.drawer_shift_id) for c in sat.after_close if c.payment_id == pay.id] == [
        (p.AfterCloseKind.paid, wednesday.id)
    ]
    wed = _report(wednesday, [late], [SATURDAY, wednesday])
    assert (wed.expected_cash, wed.paid_not_in_sales) == (150000 + 20000, 20000)
    assert [c.payment_id for c in wed.paid_into_closed] == [pay.id]
    # every peso in exactly one drawer
    assert sat.expected_cash + wed.expected_cash == 150000 + 150000 + 20000


def test_a_tablet_that_starts_on_wednesday_holds_the_late_cash() -> None:
    """The snapshot's `shift_orders` and `payment_shifts` follow the same open-day count."""
    late, wednesday = _late(4), _on(4)
    sent = orders_of_open_shifts([late], [SATURDAY, wednesday], closed_weekdays=SUN_TO_TUE)
    assert [o.id for o in sent] == [late.id]
    assert orders_of_open_shifts([late], [SATURDAY, wednesday]) == []
    held = payment_shifts(sent, [SATURDAY, wednesday], closed_weekdays=SUN_TO_TUE)
    assert [s.id for s in held] == [SATURDAY.id]
    cash = expected_cash_of(
        wednesday, sent, [], shifts=[SATURDAY, wednesday], closed_weekdays=SUN_TO_TUE
    )
    assert cash == 150000 + 20000
    assert counted(wednesday, late.payments[0], [SATURDAY], closed_weekdays=SUN_TO_TUE)


def test_the_count_stops_at_two_open_days() -> None:
    """Saturday, closed Sunday to Tuesday: Wednesday is open day 1, Thursday open day 2,
    Friday open day 3."""
    for days, drawer in ((4, True), (5, True), (6, False)):
        later = _on(days)
        got = drawer_of(_late(days).payments[0], [SATURDAY, later], closed_weekdays=SUN_TO_TUE)
        assert got == (later.id if drawer else SATURDAY.id), days


def test_an_edit_of_the_closed_days_moves_late_cash_between_drawers_by_decision() -> None:
    """#469, option A (proposed, the recommended default): the closed days have no history, so
    an owner's edit applies to every week, past reports included. $200 taken on Wednesday into
    Saturday's closed shift is Wednesday's cash while the place is closed Sunday to Tuesday, and
    Saturday's once the owner says it is open every day. Contract section 8 says so; changing
    this means storing the closed days on each shift (option B), a new decision."""
    later = _on(4)
    payment = _late(4).payments[0]
    assert drawer_of(payment, [SATURDAY, later], closed_weekdays=SUN_TO_TUE) == later.id
    assert drawer_of(payment, [SATURDAY, later], closed_weekdays=()) == SATURDAY.id


def test_a_shift_on_a_normally_closed_day_counts_as_its_own_day() -> None:
    """The register opened on a Monday it normally closes (a private event): that day counts."""
    for days, drawer in ((1, True), (2, True), (3, True), (4, True), (5, True), (6, False)):
        assert in_drawer_reach(SAT, SAT + dt.timedelta(days), SUN_TO_TUE) is drawer, days
    assert in_drawer_reach(SAT, SAT, SUN_TO_TUE)  # the same business date
    assert not in_drawer_reach(SAT, SAT - dt.timedelta(1), SUN_TO_TUE)  # never before


def test_with_no_closed_days_it_is_the_calendar_rule_of_385() -> None:
    for days in range(-1, 5):
        assert in_drawer_reach(SAT, SAT + dt.timedelta(days), ()) is (0 <= days <= 2), days


def test_no_valid_closed_days_reach_past_the_reads_calendar_range() -> None:
    """The server reads scan `NEXT_DRAWER_REACH` calendar days. A location is open at least one
    weekday (at most six closed, `app.is_closed_weekdays`), so the open-day rule never takes a
    shift past that range, from any weekday. A list of all seven (refused by the database)
    still stops there."""
    farthest = 0
    for size in range(7):
        for closed in combinations(range(1, 8), size):
            for start in range(7):
                begin = SAT + dt.timedelta(start)
                days = range(3 * NEXT_DRAWER_REACH)
                ok = [d for d in days if in_drawer_reach(begin, begin + dt.timedelta(d), closed)]
                farthest = max(farthest, *ok)
                assert ok == list(range(len(ok))), (closed, start)  # no gaps in the reach
    assert farthest == NEXT_DRAWER_REACH == 7 * NEXT_DRAWER_DAYS
    every = tuple(range(1, 8))
    assert in_drawer_reach(SAT, SAT + dt.timedelta(NEXT_DRAWER_REACH), every)
    assert not in_drawer_reach(SAT, SAT + dt.timedelta(NEXT_DRAWER_REACH + 1), every)


def test_the_last_date_there_is_does_not_break_the_count() -> None:
    last = dt.date.max
    assert in_drawer_reach(last, last, SUN_TO_TUE)
    # 9999-12-31 is a Friday: from Wednesday, Thursday is the one open day between; from
    # Tuesday, Wednesday and Thursday are two
    assert in_drawer_reach(last - dt.timedelta(2), last, SUN_TO_TUE)
    assert not in_drawer_reach(last - dt.timedelta(3), last, SUN_TO_TUE)
