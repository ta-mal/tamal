"""Builds `packages/api-contracts/vectors/shift_report.json`: the corte every implementation must
get, from the same documents.

    uv run python packages/pos-core/tests/build_shift_vectors.py

Each case is the documents a device holds (the shift under test, the location's other shifts, the
orders, the cash movements, the names) and `expected`, the `ShiftReport` the server's
`tamal_pos_core.shift_report.shift_report` works out from them. The tablet's own corte
(`apps/app/src/local/shiftReport.ts`) must give the same numbers for every field it works out.
To add a case: add it to `CASES`, run this file, commit the JSON.
"""

import datetime as dt
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    LOC,
    MANAGER,
    T0,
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
    void,
)
from shift_vectors_cap import ranking_at_the_cap, sums_past_the_cap
from shift_vectors_carried import carried_take_offs
from shift_vectors_change_fix import change_fixes
from shift_vectors_courtesy_units import courtesy_units
from shift_vectors_detail import corte_detail
from shift_vectors_discounts import corte_discounts
from shift_vectors_dish_refunds import REFUND_COLLECTS, dish_refunds
from shift_vectors_drawer_tips import COLLECTS, drawer_tips
from shift_vectors_hand_ins import (
    hand_ins,
    hand_ins_after_close,
    hand_ins_covered,
    hand_ins_elsewhere,
    hand_ins_flood,
    hand_ins_written_off,
)
from shift_vectors_lists import lists_edges, lists_flood
from shift_vectors_off_menu import OFF_MENU_CASES, off_menu_dishes
from shift_vectors_open_orders import open_orders_cases
from shift_vectors_over_drawer import over_drawer
from shift_vectors_owing import owing_cases
from shift_vectors_partial_voids import partial_voids
from shift_vectors_qr import qr_in_review
from shift_vectors_recount_pin import recount_pin
from shift_vectors_refunds import (
    hand_ins_received_then_refunded_elsewhere,
    hand_ins_refunded_after_close,
    hand_ins_refunded_elsewhere,
)
from shift_vectors_remakes import remakes
from shift_vectors_reverted import hand_ins_reverted
from shift_vectors_safe_drops import safe_drops
from shift_vectors_walkouts import walkouts
from test_shift_report import NAMES, _courtesy, _day, _sent

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report

TARGET = Path(__file__).resolve().parents[2] / "api-contracts" / "vectors" / "shift_report.json"
DEVICE0, DEVICE1 = UUID(int=20), UUID(int=21)
S1, S2, S3 = uid(8, 1), uid(8, 2), uid(8, 3)

# (name, why, the shift under test, every shift of the location, orders, movements, weekdays)
Case = tuple[str, str, UUID, list[p.Shift], list[p.Order], list[p.CashMovement], list[int]]


def _ended(doc: p.Order, status: p.OrderStatus, t: float) -> p.Order:
    kind = "closed" if status is p.OrderStatus.closed else "cancelled"
    instant: dict[str, Any] = {"closed_at" if kind == "closed" else "cancelled_at": at(t)}
    return edit(doc, t, status=status, events=[event(1, kind, t=t)], **instant)


def _day_case() -> list[Case]:
    the_shift, orders, movements = _day()
    other = shift(2)
    open_shift = the_shift.model_copy(update={"status": p.ShiftStatus.open, "close": None})
    return [
        (
            "closed_day",
            "Courtesy, percent discount, kitchen void, cancelled and reopened orders, a merged "
            "order kept for its void, another location's payment and another shift's order, "
            "tips, and every kind of cash movement.",
            the_shift.id, [the_shift, other], orders, movements, [],
        ),
        (
            "same_day_still_open",
            "The same documents while the shift is open: no count, the same expected cash.",
            open_shift.id, [open_shift, other], orders, movements, [],
        ),
    ]  # fmt: skip


def _reversals() -> list[Case]:
    closed = shift(1, close=shift_close(200, counted=155000))
    before = payment(1, 4000, method="cash", t=10, shift_id=S1).model_copy(
        update={"reversal": reversal(20)}
    )
    kept = payment(2, 5000, method="cash", t=50, shift_id=S1, tip=500).model_copy(
        update={"reversal": reversal(300)}
    )
    card = payment(3, 9000, method="card", t=60, shift_id=S1, tip=900).model_copy(
        update={"reversal": reversal(310)}
    )
    late = payment(4, 7000, method="cash", t=250, shift_id=S1).model_copy(
        update={"reversal": reversal(260)}
    )
    paid = [
        _ended(
            order([line(1, 4000)], payments=[before], id=uid(9, 1)), p.OrderStatus.cancelled, 30
        ),
        _ended(order([line(1, 5000)], payments=[kept], id=uid(9, 2)), p.OrderStatus.closed, 55),
        _ended(order([line(1, 9000)], payments=[card], id=uid(9, 3)), p.OrderStatus.closed, 65),
        _ended(order([line(1, 7000)], payments=[late], id=uid(9, 4)), p.OrderStatus.cancelled, 270),
    ]
    return [
        (
            "payment_reversed_after_close",
            "A payment taken before the count and reversed after it stays in the money the "
            "cashier counted (kept); one reversed before the close, or taken after the close "
            "and reversed, is in no number.",
            S1, [closed], paid, [], [],
        )
    ]  # fmt: skip


def _drawers() -> list[Case]:
    first = shift(1, close=shift_close(200, counted=150000))
    next_one = shift(2, opened_at=at(250), business_date=first.business_date)
    taken_late = _ended(
        order(
            [line(1, 6000)],
            payments=[payment(1, 6000, method="cash", t=260, tip=400, shift_id=S1)],
            id=uid(9, 1),
        ),
        p.OrderStatus.closed,
        261,
    )
    taken_on_time = _ended(
        order(
            [line(1, 2000)],
            payments=[payment(1, 2000, method="cash", t=100, device=1, shift_id=S1)],
            id=uid(9, 2),
        ),
        p.OrderStatus.closed,
        101,
    )
    docs = [taken_late, taken_on_time]
    return [
        (
            "late_payment_in_next_drawer_closed_shift",
            "A payment taken after the close goes to the drawer of the next shift of the "
            "register, so the closed shift's money does not hold it.",
            S1, [first, next_one], docs, [], [],
        ),
        (
            "late_payment_in_next_drawer_next_shift",
            "The same documents, the next shift's report: its drawer holds the late cash, and "
            "the sale stays in the first shift.",
            S2, [first, next_one], docs, [], [],
        ),
    ]  # fmt: skip


def _split_and_no_payment() -> list[Case]:
    a = shift(1, close=shift_close(30, counted=158000))
    b = shift(2, device_id=DEVICE1, opened_at=at(20))
    half = order([line(1, 20000)], payments=[payment(1, 8000, method="cash", t=10, shift_id=S1)])
    split = edit(
        half,
        51,
        payments=[*half.payments, payment(2, 12000, t=50, device=1, shift_id=S2)],
        status=p.OrderStatus.closed,
        closed_at=at(51),
        events=[event(1, "closed", t=51, device=1)],
    )
    open_order = order(
        [line(1, 3000)], payments=[payment(3, 3000, t=15, shift_id=S1)], id=uid(9, 2)
    )
    free = _courtesy()
    given = line(1, 5000).model_copy(update={"discount": free})
    whole_courtesy = _ended(order([given], id=uid(9, 3)), p.OrderStatus.closed, 25)
    never_paid = _ended(order([line(1, 1500)], id=uid(9, 4)), p.OrderStatus.cancelled, 27)
    docs = [split, open_order, whole_courtesy, never_paid]
    return [
        (
            "split_across_shifts_first",
            "An order paid in two shifts is sold in the shift of its closing payment; the first "
            "shift took money for a sale counted elsewhere, and still-open and unpaid orders "
            "are placed by the shift open when they ended.",
            S1, [a, b], docs, [], [],
        ),
        (
            "split_across_shifts_second",
            "The same documents, the second shift: it sold what the first one took part of.",
            S2, [a, b], docs, [], [],
        ),
    ]  # fmt: skip


def _standing_values() -> list[Case]:
    held = shift(
        1,
        close=shift_close(100, counted=140000),
        flags=[p.SyncFlag.sync_conflict],
        resolution=p.ShiftResolution(
            at=at(150), by=UUID(int=99), opening_float=140000, counted_cash=135000
        ),
    )
    recounted = shift(
        2,
        close=shift_close(100, counted=141000),
        recount=p.ShiftReceived(
            device_id=DEVICE0, received_at=at(500), close=shift_close(400, counted=143000)
        ),
    )
    sale = _ended(
        order(
            [line(1, 8000)],
            payments=[payment(1, 8000, method="cash", t=20, shift_id=S1)],
            id=uid(9, 1),
        ),
        p.OrderStatus.closed,
        21,
    )
    sale2 = _ended(
        order(
            [line(1, 3000)],
            payments=[payment(1, 3000, method="cash", t=20, shift_id=S2)],
            id=uid(9, 2),
        ),
        p.OrderStatus.closed,
        21,
    )
    moves = [
        cash(1, 1000, shift_id=S1, kind=p.CashMovementKind.cash_in, t=5, authorized_by=MANAGER),
        cash(2, 500, shift_id=S2, kind=p.CashMovementKind.withdrawal, t=6),
    ]
    # the float was cleared while the shift was open (counted_cash null) and the device pulled it
    # before it closed, so it summed from the cleared float: nothing to move afterwards
    cleared_open = shift(
        3,
        close=_summed_from(shift_close(100, counted=141000), 140000),
        opening_float=150000,
        resolution=p.ShiftResolution(
            at=at(50), by=UUID(int=99), opening_float=140000, counted_cash=None
        ),
    )
    sale3 = _ended(
        order(
            [line(1, 4000)],
            payments=[payment(1, 4000, method="cash", t=20, shift_id=S3)],
            id=uid(9, 3),
        ),
        p.OrderStatus.closed,
        21,
    )
    return [
        (
            "float_cleared_while_open_then_closed",
            "A float a person cleared while the shift was open is already in the close's "
            "expected cash: the corte is the server's, not moved again.",
            S3, [cleared_open], [sale3], [], [],
        ),
        (
            "float_and_count_that_stand",
            "A held shift reports the person's resolution (float and count), not the device's.",
            S1, [held, recounted], [sale, sale2], moves, [],
        ),
        (
            "recount_that_stands",
            "A standing recount replaces the close's count.",
            S2, [held, recounted], [sale, sale2], moves, [],
        ),
    ]  # fmt: skip


def _summed_from(close: p.ShiftClose, opening_float: int) -> p.ShiftClose:
    """The close as a device made it, summed from `opening_float` (`ShiftClose.opening_float`,
    v0.43): `_counted_against` sums its `expected_cash` with the server's report from that float."""
    return close.model_copy(update={"opening_float": opening_float})


def _float_clearances() -> list[Case]:
    """#718: the float a close was summed from decides how a float cleared later moves the cash
    the shift was counted against; the order of the clearances alone cannot tell it."""
    sale = _ended(
        order(
            [line(1, 4000)],
            payments=[payment(1, 4000, method="cash", t=20, shift_id=S1)],
            id=uid(9, 4),
        ),
        p.OrderStatus.closed,
        21,
    )
    # cleared while open (140000), pulled, closed from it; a manager cleared again after the
    # close, with a count and another float (145000)
    again = shift(
        1,
        close=_summed_from(shift_close(100, counted=149000), 140000),
        resolution=p.ShiftResolution(
            at=at(150), by=UUID(int=99), opening_float=145000, counted_cash=149000
        ),
    )
    # cleared while open (140000) but the tablet closed offline before it pulled the clearance
    offline = shift(
        1,
        close=_summed_from(shift_close(100, counted=144000), 150000),
        resolution=p.ShiftResolution(
            at=at(50), by=UUID(int=99), opening_float=140000, counted_cash=None
        ),
    )
    # a payment arrives after the close (the corte lists it in `after_close`), and a manager
    # cleared the float with a count since
    late = _ended(
        order(
            [line(1, 2500)],
            payments=[payment(1, 2500, method="cash", t=300, shift_id=S1)],
            id=uid(9, 5),
        ),
        p.OrderStatus.closed,
        301,
    )
    changed_since = shift(
        1,
        close=_summed_from(shift_close(100, counted=149000), 150000).model_copy(
            update={"expected_cash": 154000, "difference": -5000}  # 150000 + the 4000 sale
        ),
        resolution=p.ShiftResolution(
            at=at(400), by=UUID(int=99), opening_float=145000, counted_cash=149000
        ),
    )
    # the close was summed from 150000; the standing recount after a clearance to 140000 was
    # summed from that float (the tablet pulled it in between)
    recounted_after = shift(
        1,
        close=_summed_from(shift_close(100, counted=149000), 150000),
        recount=p.ShiftReceived(
            device_id=DEVICE0,
            received_at=at(500),
            close=_summed_from(shift_close(400, counted=143000), 140000),
        ),
        resolution=p.ShiftResolution(
            at=at(200), by=UUID(int=99), opening_float=140000, counted_cash=None
        ),
    )
    return [
        (
            "closed_with_changes_after_the_close_and_a_float_cleared_since",
            "Something changed after the count and a float was cleared since: the corte keeps "
            "what the cashier was counted against, the float that stands is the clearance's.",
            S1, [changed_since], [sale, late], [], [],
        ),
        (
            "recount_summed_from_another_float_than_the_close",
            "The recount that stands was summed from a float cleared after the close; the "
            "close it follows was summed from the opening's.",
            S1, [recounted_after], [sale], [], [],
        ),
        (
            "float_cleared_again_after_the_close",
            "The close was summed from a float cleared while open; a later clearance moves it "
            "by the new float less that one, not less the shift's opening float.",
            S1, [again], [sale], [], [],
        ),
        (
            "closed_offline_before_the_clearance",
            "The tablet closed before it pulled a clearance made while open: its sum is from "
            "the old float, and the cleared float moves it.",
            S1, [offline], [sale], [], [],
        ),
    ]  # fmt: skip


LEGACY_TWINS = ("float_cleared_while_open_then_closed", "float_and_count_that_stand")
"""Cases sent again as a close from before v0.43 (`<name>_before_v0_43`): the same documents
without `ShiftClose.opening_float`, where a tablet falls back to the clearance's kind."""


def _long_list() -> list[Case]:
    """Many voids and tickets: sums only, no cap on a number."""
    the_shift = shift(1)
    docs = [
        _ended(
            order(
                [_sent(line(1, 1000 + n)).model_copy(update={"void": void(5)}), line(2, 500 + n)],
                payments=[payment(1, 500 + n, method="transfer", t=10, shift_id=S1, tip=n)],
                id=uid(9, n),
                folio=f"A-{n:04d}",
            ),
            p.OrderStatus.closed,
            20,
        )
        for n in range(1, 8)
    ]
    return [
        (
            "many_tickets_and_methods",
            "Several tickets with kitchen voids paid by transfer, summed once each.",
            S1, [the_shift], docs, [], [],
        )
    ]  # fmt: skip


def _courtesy_flood() -> list[Case]:
    """#847: 53 courtesies, with equal amounts and equal instants: the list keeps the 50 biggest
    (the earliest of equal ones), by time, and says how many it left out; the sum counts all."""
    the_shift = shift(1)
    docs = []
    for n in range(1, 54):
        free = _courtesy(n % 7).model_copy(
            update={"by": WAITER, "authorized_by": MANAGER if n % 2 else None}
        )
        docs.append(
            _ended(
                order(
                    [line(1, 1000 + (n % 5) * 10, device=n).model_copy(update={"discount": free})],
                    payments=[payment(1, 1, method="transfer", t=10, shift_id=S1)],
                    id=uid(9, n),
                    folio=f"A-{n:04d}",
                ),
                p.OrderStatus.closed,
                20,
            )
        )
    return [
        (
            "courtesy_flood",
            "53 courtesies with ties on amount and instant: 50 are listed, 3 counted as omitted.",
            S1, [the_shift], docs, [], [],
        )
    ]  # fmt: skip


def _edges() -> list[Case]:
    """The rules a plain day never reaches: open days, equal clocks, devices, dates."""
    day = T0.date()
    first = shift(1, close=shift_close(200, counted=150000))
    cash_late = _ended(
        order(
            [line(1, 4000)],
            payments=[payment(1, 4000, method="cash", t=300, tip=100, shift_id=S1)],
            id=uid(9, 1),
        ),
        p.OrderStatus.closed,
        301,
    )
    far = shift(2, opened_at=at(400), business_date=day + dt.timedelta(days=4))
    twin2 = shift(2, opened_at=at(250), business_date=day)
    twin3 = shift(3, opened_at=at(250), business_date=day)
    docs_twin = [
        _ended(
            order(
                [line(1, 2500)],
                payments=[payment(1, 2500, method="cash", t=260, shift_id=S1)],
                id=uid(9, 2),
            ),
            p.OrderStatus.closed,
            261,
        )
    ]
    # unpaid orders ended on different devices and dates, with three shifts open
    sa = shift(1)
    sb = shift(2, device_id=DEVICE1, opened_at=at(5))
    sc = shift(3, device_id=DEVICE1, opened_at=at(6), business_date=day + dt.timedelta(days=1))

    def unpaid(n: int, device: int, date: dt.date) -> p.Order:
        base = order([line(1, 1000 * n)], id=uid(9, n), business_date=date)
        return edit(
            base,
            20,
            status=p.OrderStatus.cancelled,
            cancelled_at=at(20),
            events=[event(1, "cancelled", t=20, device=device)],
        )

    unpaid_docs = [
        unpaid(1, 1, day),
        unpaid(2, 0, day),
        unpaid(3, 1, day + dt.timedelta(days=3)),
        unpaid(4, 1, day + dt.timedelta(days=1)),  # the shift of its own date
        unpaid(5, 0, day + dt.timedelta(days=1)),  # the device beats the date
    ]
    # a payment stamped after the order ended (a clock behind), with and without a reopen
    ahead = _ended(
        order([line(1, 3000)], payments=[payment(1, 3000, t=60, shift_id=S1)], id=uid(9, 4)),
        p.OrderStatus.closed,
        50,
    )
    reopened = edit(
        _ended(
            order([line(1, 3500)], payments=[payment(1, 3500, t=60, shift_id=S1)], id=uid(9, 5)),
            p.OrderStatus.closed,
            50,
        ),
        55,
        events=[event(1, "closed", t=50, device=1), event(2, "reopened", t=55, device=1)],
        reopen_count=1,
    )
    open_s1 = shift(1, close=shift_close(500, counted=150000))
    open_s2 = shift(2, device_id=DEVICE1, opened_at=at(0))
    # voucher, and a late payment reversed after the next shift's own close
    nxt = shift(2, opened_at=at(250), close=shift_close(400, counted=150000))
    voucher = _ended(
        order(
            [line(1, 1200)],
            payments=[payment(1, 1200, method="voucher", t=100, tip=50, shift_id=S1)],
            id=uid(9, 6),
        ),
        p.OrderStatus.closed,
        101,
    )
    refunded = _ended(
        order(
            [line(1, 800)],
            payments=[
                payment(1, 800, method="cash", t=260, shift_id=S1).model_copy(
                    update={"reversal": reversal(450)}
                )
            ],
            id=uid(9, 7),
        ),
        p.OrderStatus.closed,
        261,
    )
    return [
        (
            "drawer_reach_without_closed_days",
            "A late payment four days on is out of the next shift's reach with no closed day.",
            S2, [first, far], [cash_late], [], [],
        ),
        (
            "drawer_reach_counts_open_days_only",
            "The same documents with Wednesday and Thursday closed: reach, so the cash is in.",
            S2, [first, far], [cash_late], [], [3, 4],
        ),
        (
            "drawer_equal_clocks_lowest_id_holds",
            "Two shifts opened at the same instant: the lowest id holds the late cash.",
            S2, [first, twin2, twin3], docs_twin, [], [],
        ),
        (
            "drawer_equal_clocks_other_one_empty",
            "The same documents, the other twin: nothing of the late cash.",
            S3, [first, twin2, twin3], docs_twin, [], [],
        ),
        (
            "unpaid_orders_device_and_date_a",
            "Unpaid orders go to the shift of the device that ended them, within a day.",
            S1, [sa, sb, sc], unpaid_docs, [], [],
        ),
        (
            "unpaid_orders_device_and_date_b",
            "The same documents, the second shift (the other device).",
            S2, [sa, sb, sc], unpaid_docs, [], [],
        ),
        (
            "unpaid_orders_device_and_date_c",
            "The same documents, the third shift (the next day).",
            S3, [sa, sb, sc], unpaid_docs, [], [],
        ),
        (
            "payment_stamped_after_the_end_first",
            "A payment stamped after the order ended closes it, unless a reopen came between.",
            S1, [open_s1, open_s2], [ahead, reopened], [], [],
        ),
        (
            "payment_stamped_after_the_end_second",
            "The same documents, the other shift: the reopened order falls to the open one.",
            S2, [open_s1, open_s2], [ahead, reopened], [], [],
        ),
        (
            "voucher_and_late_cash_refunded_after_next_close",
            "Voucher is a method; a late payment reversed after the next shift's close stays "
            "in that drawer's money.",
            S2, [first, nxt], [voucher, refunded], [], [],
        ),
        (
            "voucher_and_late_cash_refunded_first",
            "The same documents, the first shift: the voucher and no late cash.",
            S1, [first, nxt], [voucher, refunded], [], [],
        ),
    ]  # fmt: skip


CASES: list[Callable[[], list[Case]]] = [
    _day_case, _reversals, _drawers, _split_and_no_payment, _standing_values, _float_clearances,
    _long_list, _courtesy_flood, _edges, qr_in_review, lists_flood,
    lists_edges, sums_past_the_cap, ranking_at_the_cap, partial_voids, hand_ins, hand_ins_flood,
    hand_ins_covered, hand_ins_after_close, hand_ins_written_off, hand_ins_elsewhere,
    hand_ins_refunded_elsewhere, hand_ins_refunded_after_close,
    hand_ins_received_then_refunded_elsewhere, hand_ins_reverted, carried_take_offs, remakes,
    drawer_tips,
    safe_drops, corte_detail, dish_refunds, recount_pin, courtesy_units, change_fixes,
    corte_discounts, open_orders_cases, off_menu_dishes, owing_cases, over_drawer, walkouts,
]  # fmt: skip

NAMES_OF_ALL = {**NAMES, WAITER: "Pedro", CASHIER: "Ana", MANAGER: "Luis"}


def _report(
    shifts: list[p.Shift],
    under_test: UUID,
    orders: list[p.Order],
    movements: list[p.CashMovement],
    weekdays: list[int],
    collects: bool = False,
    off_menu: list[UUID] | None = None,
) -> p.ShiftReport:
    return shift_report(
        next(s for s in shifts if s.id == under_test),
        orders,
        movements,
        location_name="Centro",
        names=NAMES_OF_ALL,
        shifts=shifts,
        closed_weekdays=weekdays,
        waiters_collect=collects,
        off_menu=off_menu or [],
    )


def _counted_against(
    shifts: list[p.Shift],
    under_test: UUID,
    orders: list[p.Order],
    movements: list[p.CashMovement],
    weekdays: list[int],
) -> list[p.Shift]:
    """The shifts with the closed one's `expected_cash` and `difference` as its device summed
    them when it closed: the server's report of the shift as the device held it, with no
    clearance and the float the close was summed from (`ShiftClose.opening_float`; the shift's
    own when the case sets none). So the sum never comes from the tablet's rule for moving it.
    Left as built when something changed after the close (`after_close`): then the two differ by
    design (a tablet keeps what the cashier was counted against)."""
    mine = next(s for s in shifts if s.id == under_test)
    if mine.close is None:
        return shifts
    if _report(shifts, under_test, orders, movements, weekdays).after_close:
        return shifts

    def fixed(close: p.ShiftClose, shift_by: int = 0) -> p.ShiftClose:
        # `shift_by`: a close that does not stand gets a different sum, so a tablet that
        # reads the wrong close fails
        summed_from = mine.opening_float if close.opening_float is None else close.opening_float
        held_then = mine.model_copy(update={"opening_float": summed_from, "resolution": None})
        then = [held_then if s.id == under_test else s for s in shifts]
        sum_ = _report(then, under_test, orders, movements, weekdays).expected_cash + shift_by
        return close.model_copy(
            update={
                "expected_cash": sum_,
                "difference": close.counted_cash - sum_,
                "opening_float": summed_from,
            }
        )

    recount = mine.recount
    held = p.SyncFlag.sync_conflict in (mine.flags or [])
    recount_stands = recount is not None and recount.close is not None and not held
    update: dict[str, Any] = {"close": fixed(mine.close, 700 if recount_stands else 0)}
    if recount is not None and recount.close is not None:
        update["recount"] = recount.model_copy(
            update={"close": fixed(recount.close, 0 if recount_stands else 700)}
        )
    return [s.model_copy(update=update) if s.id == under_test else s for s in shifts]


def _before_v0_43(shifts: list[p.Shift], under_test: UUID) -> list[p.Shift]:
    """The shifts with the closed one's closes as a device before v0.43 sent them: no float."""

    def bare(close: p.ShiftClose | None) -> p.ShiftClose | None:
        return None if close is None else close.model_copy(update={"opening_float": None})

    def old(s: p.Shift) -> p.Shift:
        recount = s.recount
        if recount is not None:
            recount = recount.model_copy(update={"close": bare(recount.close)})
        return s.model_copy(update={"close": bare(s.close), "recount": recount})

    return [old(s) if s.id == under_test else s for s in shifts]


def _all_cases() -> list[tuple[str, str, UUID, list[p.Shift], Case]]:
    """Each case with the shifts as its devices sent them, and the legacy twins."""
    out: list[tuple[str, str, UUID, list[p.Shift], Case]] = []
    for make in CASES:
        for each in make():
            name, why, under_test, built, orders, movements, weekdays = each
            shifts = _counted_against(built, under_test, orders, movements, weekdays)
            out.append((name, why, under_test, shifts, each))
            if name in LEGACY_TWINS:
                twin_why = f"{why} The close comes from before v0.43 (no `opening_float`)."
                twin = _before_v0_43(shifts, under_test)
                out.append((f"{name}_before_v0_43", twin_why, under_test, twin, each))
    return out


def build() -> str:
    cases = []
    for name, why, under_test, shifts, each in _all_cases():
        _, _, _, _, orders, movements, weekdays = each
        collects = name in COLLECTS | REFUND_COLLECTS
        off_menu = OFF_MENU_CASES.get(name)
        report = _report(shifts, under_test, orders, movements, weekdays, collects, off_menu)
        # #1632: `waiters_collect` only where it is on, so the older cases read as they did
        where: dict[str, Any] = {"waiters_collect": True} if collects else {}
        # #1930: the catalog's off-menu items, only in the cases that have one
        if off_menu:
            where["off_menu"] = [str(item) for item in off_menu]
        cases.append(
            {
                "name": name,
                "why": why,
                "shift_id": str(under_test),
                "shifts": [s.model_dump(mode="json") for s in shifts],
                "orders": [o.model_dump(mode="json") for o in orders],
                "cash_movements": [m.model_dump(mode="json") for m in movements],
                "names": {str(who): person for who, person in NAMES_OF_ALL.items()},
                "location_name": "Centro",
                "closed_weekdays": weekdays,
                **where,
                "expected": report.model_dump(mode="json"),
            }
        )
    names = [c["name"] for c in cases]
    assert len(set(names)) == len(names), "case names must be unique"
    doc = {
        "about": "The corte of docs/tamal/03-api-contract.md section 5.5. For each case, the "
        "shift `shift_id` of `shifts`, worked out from `orders` and `cash_movements`, must give "
        "`expected` (every field except `moved_sales` and `moved_sales_omitted`, which need the "
        "server's receipts: a tablet leaves them empty).",
        "cases": cases,
    }
    return json.dumps(doc, indent=1, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    TARGET.write_text(build(), encoding="utf-8")
    print(f"wrote {TARGET} ({len(CASES)} makers)")
    _ = LOC
