"""#950 (proposed): a QR payment a device made (an order marked `device_qr_fact`, #903) is never
money collected in the corte. It is listed apart as "en revisión" with who entered it, and the
cash, the tips and the methods leave it out. The sale still counts: the server never refuses a
sale that already happened (contract section 5)."""

from pos_documents import WAITER, at, line, order, shift, uid
from test_shift_report import NAMES, _closed, _pay, _report, _sent

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX

MARK = [p.SyncFlag.permission_missing, p.SyncFlag.device_qr_fact]


def _qr_order(n: int, amount: int, *, flags: list[p.SyncFlag], tip: int = 0) -> p.Order:
    """A closed order of the shift paid by one `qr` payment, entered by the waiter."""
    paid = _pay(n, amount, device=n, method="qr", tip=tip).model_copy(
        update={"created_by": WAITER, "created_at": at(5 + n)}
    )
    doc = order(
        [_sent(line(1, amount, device=n))],
        payments=[paid],
        id=uid(9, 200 + n),
        folio=f"Q-{n:04d}",
        flags=flags,
    )
    return _closed(doc)


def test_a_device_made_qr_payment_is_in_review_and_never_collected() -> None:
    mine = shift(1)
    forged = _qr_order(1, 5000, flags=MARK, tip=500)
    report = _report(mine, [forged], [], names=NAMES)
    assert report.by_method == []
    assert report.tips == 0
    assert report.expected_cash == report.opening_float
    assert [(r.folio, r.amount, r.tip, r.created_by) for r in report.qr_in_review] == [
        ("Q-0001", 5000, 500, WAITER)
    ]
    assert report.qr_in_review[0].payment_id == forged.payments[0].id
    assert report.qr_in_review_amount == 5000
    assert report.qr_in_review_omitted == 0
    assert WAITER in report.staff_names
    # the sale happened: the report still counts it
    assert report.orders_closed == 1
    assert report.net_sales == forged.totals.total


def test_a_qr_payment_the_server_made_still_counts() -> None:
    mine = shift(1)
    honest = _qr_order(1, 5000, flags=[], tip=500)
    report = _report(mine, [honest], [], names=NAMES)
    assert [(m.method, m.amount, m.tips) for m in report.by_method] == [
        (p.PaymentMethod.qr, 5000, 500)
    ]
    assert report.tips == 500
    assert report.qr_in_review == []
    assert report.qr_in_review_amount == 0


def test_only_the_qr_payments_of_a_marked_order_leave_the_money() -> None:
    """The mark is on the order: its cash payment is still cash (the cashier counts it)."""
    mine = shift(1)
    cash = _pay(2, 3000, device=2, method="cash")
    qr = _pay(3, 2000, device=2, method="qr").model_copy(update={"created_by": WAITER})
    doc = _closed(
        order(
            [_sent(line(1, 5000, device=2))],
            payments=[cash, qr],
            id=uid(9, 300),
            folio="Q-0300",
            flags=MARK,
        )
    )
    report = _report(mine, [doc], [], names=NAMES)
    assert [(m.method, m.amount) for m in report.by_method] == [(p.PaymentMethod.cash, 3000)]
    assert report.expected_cash == report.opening_float + 3000
    assert [(r.amount, r.created_by) for r in report.qr_in_review] == [(2000, WAITER)]


def test_a_marked_order_not_in_the_sales_is_not_paid_not_in_sales() -> None:
    mine = shift(1)
    marked = _qr_order(1, 5000, flags=MARK)
    still_open = marked.model_copy(update={"status": p.OrderStatus.open, "closed_at": None})
    report = _report(mine, [still_open], [], names=NAMES)
    assert report.paid_not_in_sales == 0
    assert report.qr_in_review_amount == 5000


def test_more_than_fifty_rows_keep_the_biggest_and_count_every_one() -> None:
    mine = shift(1)
    orders = [_qr_order(n, 1000 + n * 10, flags=MARK) for n in range(1, SHIFT_REPORT_LIST_MAX + 2)]
    report = _report(mine, orders, [], names=NAMES)
    assert len(report.qr_in_review) == SHIFT_REPORT_LIST_MAX
    assert report.qr_in_review_omitted == 1
    assert report.qr_in_review_amount == sum(1000 + n * 10 for n in range(1, 52))
    assert "Q-0001" not in {r.folio for r in report.qr_in_review}
    assert report.by_method == []


def test_a_forged_payment_naming_a_shift_the_server_does_not_know_is_not_paid_elsewhere() -> None:
    """Review of #955: the order's sale is this shift's, its payment is in no shift's money:
    the forged amount must not read as "sale paid in another shift" either."""
    mine = shift(1)
    forged = _qr_order(1, 5000, flags=MARK)
    stray = forged.payments[0].model_copy(update={"shift_id": uid(8, 99)})
    doc = forged.model_copy(update={"payments": [stray]})
    report = _report(mine, [doc], [], names=NAMES)
    assert report.net_sales == doc.totals.total
    assert report.sales_paid_elsewhere == 0
    assert report.by_method == []


def test_a_forged_payment_taken_after_the_close_is_never_a_paid_row() -> None:
    from pos_documents import shift_close

    mine = shift(1, close=shift_close(50, counted=150000))
    forged = _qr_order(1, 5000, flags=MARK)
    late = forged.payments[0].model_copy(update={"created_at": at(300)})
    doc = forged.model_copy(update={"payments": [late]})
    report = _report(mine, [doc], [], names=NAMES)
    assert [c for c in report.after_close if c.kind is p.AfterCloseKind.paid] == []
    assert report.paid_into_closed == []
