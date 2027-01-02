"""#1822 (proposed, recommended default "mesas-abiertas"): the corte names the tables still open
at its cut and the payments taken on them, apart from the payments on sales of other cortes.
Every number is worked out by hand in the comments."""

from pos_documents import at, edit, event, line, shift, shift_close
from shift_vectors_open_orders import (
    R1,
    R2,
    _closed,
    _mesa,
    _pay,
    changed_after_the_cut_orders,
    earlier_corte_orders,
    earlier_corte_shifts,
    round_50_orders,
    round_50_shift,
)

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report


def _report(
    s: p.Shift, orders: list[p.Order], shifts: list[p.Shift] | None = None
) -> p.ShiftReport:
    return shift_report(s, orders, [], location_name="Centro", names={}, shifts=shifts or [s])


def test_round_50_charges_on_an_open_table_are_not_from_other_cortes() -> None:
    report = _report(round_50_shift(), round_50_orders())
    # Mesa 1 is the only closed bill: $90.00 + $85.00
    assert (report.orders_closed, report.net_sales, report.dish_refunds) == (1, 17500, 8500)
    # cash $175.00 + $85.00, card $45.00 + $75.00; tips $26.25 + $11.25
    assert [(m.method.value, m.count, m.amount) for m in report.by_method] == [
        ("cash", 2, 26000),
        ("card", 2, 12000),
    ]
    assert report.tips == 3750
    # Mesa 5's three seats: $45.00 + $85.00 + $75.00, on a table open at the close
    assert (report.paid_not_in_sales, report.paid_on_open_orders) == (20500, 20500)
    assert report.sales_paid_elsewhere == 0


def test_round_50_lists_the_four_open_tables_and_what_is_still_owed() -> None:
    report = _report(round_50_shift(), round_50_orders())
    # Mesa 5 $570.00 - $205.00 = $365.00; Mesa 2 $130.00, 3 $90.00, 4 $45.00
    assert report.open_orders_count == 4
    assert report.open_orders_due == 36500 + 13000 + 9000 + 4500
    assert [(r.table_label, r.total, r.paid, r.due) for r in report.open_orders] == [
        ("5", 57000, 20500, 36500),
        ("2", 13000, 0, 13000),
        ("3", 9000, 0, 9000),
        ("4", 4500, 0, 4500),
    ]


def test_round_50_while_the_shift_is_open_reads_the_same_tables() -> None:
    report = _report(round_50_shift(closed=False), round_50_orders())
    assert (report.open_orders_count, report.paid_on_open_orders) == (4, 20500)


def test_a_payment_on_a_sale_of_an_earlier_corte_stays_de_otros_cortes() -> None:
    shifts = earlier_corte_shifts()
    report = _report(shifts[1], earlier_corte_orders(), shifts)
    # Mesa 9's $30.00 (sold in R0) and Mesa 8's $40.00 (open) are both outside R1's sales;
    # only Mesa 8's is on a table open at R1's close
    assert (report.net_sales, report.paid_not_in_sales, report.paid_on_open_orders) == (
        0,
        3000 + 4000,
        4000,
    )
    # Mesa 8 only: Mesa 9 closed again by the cut, Mesa 7 opened after it, Mesa 6 merged away
    assert [(r.table_label, r.paid, r.due) for r in report.open_orders] == [("8", 4000, 8000)]
    assert (report.open_orders_count, report.open_orders_due) == (1, 8000)


def test_a_payment_changed_after_the_cut_is_paid_once_on_the_open_table() -> None:
    # #1829: Mesa 12 ($120.00) paid $40.00 by card at 40 on R2, changed to cash at 420 (the new
    # payment dated 40): at R1's cut (300) only the card was live, so $40.00 paid, $80.00 due
    report = _report(round_50_shift(), changed_after_the_cut_orders())
    assert [(r.table_label, r.paid, r.due) for r in report.open_orders] == [("12", 4000, 8000)]
    assert report.paid_on_open_orders == 0  # paid in R2's drawer, not in R1's money


def test_a_closed_cortes_open_tables_read_the_same_once_a_later_shift_closes_them() -> None:
    orders = round_50_orders()
    before = _report(round_50_shift(), orders)
    later = shift(52, opened_at=at(350))
    mesa5 = next(o for o in orders if o.table_label == "5")
    rest = edit(mesa5, 400, payments=[*mesa5.payments, _pay(20, 36500, t=400, shift_id=R2)])
    paid = [_closed(rest, 401, 20) if o.id == mesa5.id else o for o in orders]
    after = _report(round_50_shift(), paid, [round_50_shift(), later])
    assert after.open_orders == before.open_orders
    assert (after.paid_on_open_orders, after.open_orders_count) == (20500, 4)


def test_a_table_reopened_before_the_cut_is_open_and_one_reopened_after_is_not() -> None:
    s = shift(53, close=shift_close(300))
    sold = _closed(_mesa(30, [5000], [_pay(30, 5000, t=20, shift_id=s.id)]), 30, 30)
    early = edit(sold, 100, status=p.OrderStatus.open, closed_at=None, reopen_count=1,
                 events=[*sold.events, event(630, "reopened", t=100, cycle=1)])  # fmt: skip
    late = edit(sold, 400, status=p.OrderStatus.open, closed_at=None, reopen_count=1,
                events=[*sold.events, event(630, "reopened", t=400, cycle=1)])  # fmt: skip
    assert _report(s, [early]).open_orders_count == 1
    assert _report(s, [late]).open_orders_count == 0


def test_the_list_keeps_the_fifty_biggest_dues_and_counts_every_table() -> None:
    s = shift(54)
    orders = [
        _mesa(100 + n, [1000 + n * 100], [], t=n).model_copy(update={"location_id": s.location_id})
        for n in range(52)
    ]
    report = _report(s, orders)
    assert report.open_orders_count == 52
    assert report.open_orders_due == sum(1000 + n * 100 for n in range(52))
    # the two smallest dues ($10.00 and $11.00) are left out; the rest stay in opening order
    assert [r.due for r in report.open_orders] == [1000 + n * 100 for n in range(2, 52)]


def test_a_dish_added_after_the_cut_moves_the_total_not_the_payments() -> None:
    orders = round_50_orders()
    mesa2 = next(o for o in orders if o.table_label == "2")
    more = edit(mesa2, 400, lines=[*mesa2.lines, line(5999, 2000, t=400, item=4)])
    report = _report(round_50_shift(), [more if o.id == mesa2.id else o for o in orders])
    row = next(r for r in report.open_orders if r.table_label == "2")
    assert (row.total, row.paid, row.due) == (15000, 0, 15000)
    assert report.paid_on_open_orders == 20500
    _ = R1
