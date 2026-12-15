"""#962 (security advisory of #954): a rogue tablet pushes payments whose amounts and tips are
each inside the cap, but together pass `MAX_CENTS`. The server never refuses a sale that
already happened (contract section 5), so the corte still builds: a sum stops at `MAX_CENTS`
(it reads "at least that much") and never raises."""

import logging

import pytest
from pos_documents import WAITER, at, shift, uid
from test_shift_qr_in_review import MARK, _qr_order
from test_shift_report import NAMES, _closed, _pay, _report, _sent

from tamal_contracts import pos as p
from tamal_contracts.common import MAX_CENTS
from tamal_pos_core.money_cap import capped
from tamal_pos_core.shift_report import shift_report

BIG = MAX_CENTS - 10


def test_a_sum_stops_at_the_cap() -> None:
    assert capped([BIG, BIG]) == MAX_CENTS
    assert capped([1, 2, 3]) == 6
    assert capped([]) == 0


def test_payments_in_review_past_the_cap_still_build_the_corte() -> None:
    mine = shift(1)
    rows = [_qr_order(n, BIG, flags=MARK, tip=BIG) for n in (1, 2)]
    report = _report(mine, rows, [], names=NAMES)
    assert report.qr_in_review_amount == MAX_CENTS
    assert report.qr_in_review_tips == MAX_CENTS
    assert [r.amount for r in report.qr_in_review] == [BIG, BIG]


def test_a_capped_corte_logs_which_fields_and_where_but_no_amount(
    caplog: pytest.LogCaptureFixture,
) -> None:
    mine = shift(1)
    rows = [_qr_order(n, BIG, flags=MARK, tip=BIG) for n in (1, 2)]
    with caplog.at_level(logging.WARNING, logger="tamal_pos_core"):
        _report(mine, rows, [], names=NAMES)
        _report(mine, [], [], names=NAMES)  # a corte inside the cap says nothing
    [record] = caplog.records
    text = record.getMessage()
    assert "shift report" in text
    assert "qr_in_review_amount" in text and "qr_in_review_tips" in text
    assert str(mine.location_id) in text and str(mine.id) in text
    assert str(BIG) not in text and str(MAX_CENTS) not in text


def test_cash_payments_past_the_cap_still_build_the_corte() -> None:
    mine = shift(1)
    rows = []
    for n in (1, 2):
        pay = _pay(n, BIG, device=n, method="cash", tip=BIG).model_copy(
            update={"created_by": WAITER, "created_at": at(5 + n)}
        )
        rows.append(_closed(_order_of(n, pay)))
    report = _report(mine, rows, [], names=NAMES)
    assert report.tips == MAX_CENTS
    assert report.by_method[0].amount == MAX_CENTS
    assert report.by_method[0].tips == MAX_CENTS


def _late(n: int, into: p.Shift, *, closed: bool = True) -> p.Order:
    """BIG centavos in cash paid at 35 into `into` (a shift closed at 30)."""
    from pos_documents import edit, event, line, order, payment

    pay = payment(n, BIG, method="cash", t=35, device=1, shift_id=into.id)
    doc = order([line(n, BIG)], payments=[pay], id=uid(9, 500 + n), folio=f"L-{n:04d}")
    if not closed:
        return doc
    done = event(50 + n, "closed", t=36, device=1)
    return edit(doc, 36, status=p.OrderStatus.closed, closed_at=at(36), events=[done])


def test_cash_into_a_closed_shift_past_the_cap_caps_the_elsewhere_and_the_next_drawer() -> None:
    from pos_documents import shift_close

    a = shift(1, close=shift_close(30, counted=150000))
    a2 = shift(2, opened_at=at(31))
    rows = [_late(1, a), _late(2, a)]
    first = shift_report(a, rows, [], location_name="C", names=NAMES, shifts=[a, a2])
    assert first.sales_paid_elsewhere == MAX_CENTS
    assert first.net_sales == MAX_CENTS
    nxt = shift_report(a2, rows, [], location_name="C", names=NAMES, shifts=[a, a2])
    assert nxt.expected_cash == MAX_CENTS


def test_unclosed_orders_paid_past_the_cap_cap_paid_not_in_sales() -> None:
    mine = shift(1)
    rows = [_late(1, mine, closed=False), _late(2, mine, closed=False)]
    report = _report(mine, rows, [], names=NAMES)
    assert report.paid_not_in_sales == MAX_CENTS


def test_sales_discounts_tax_and_courtesies_past_the_cap_are_capped() -> None:
    from pos_documents import line, order
    from test_shift_report import _courtesy, _percent

    mine = shift(1)
    rows: list[p.Order] = []
    for n in range(1, 21):
        one = _sent(line(1, BIG, device=n))
        if n > 16:
            one = one.model_copy(update={"discount": _courtesy()})
        elif n > 12:
            one = one.model_copy(update={"discount": _percent("50")})
        rows.append(_closed(order([one], payments=[], id=uid(9, 600 + n), folio=f"D-{n:04d}")))
    report = _report(mine, rows, [], names=NAMES)
    assert report.net_sales == MAX_CENTS
    assert report.tax == MAX_CENTS
    assert report.discounts == MAX_CENTS
    assert report.courtesies == MAX_CENTS


def test_expected_cash_and_difference_stay_inside_the_cap() -> None:
    from pos_documents import cash, shift_close

    closed = shift(1, close=shift_close(30, counted=150000))
    out = [cash(n, BIG, kind=p.CashMovementKind.cash_out) for n in (1, 2)]
    report = shift_report(closed, [], out, location_name="Centro", names={}, shifts=[closed])
    assert report.expected_cash == -MAX_CENTS
    assert report.difference == MAX_CENTS


def test_voided_lines_past_the_cap_still_build_the_corte() -> None:
    from pos_documents import line, order, void

    mine = shift(1)
    voided = [_sent(line(n, BIG, device=n)).model_copy(update={"void": void(5)}) for n in (1, 2)]
    doc = _closed(order(voided, payments=[], id=uid(9, 400), folio="V-0001"))
    report = _report(mine, [doc], [], names=NAMES)
    assert report.voids_count == 2
    assert report.voids_amount <= MAX_CENTS


def _order_of(n: int, pay: p.Payment) -> p.Order:
    from pos_documents import line, order

    return order(
        [_sent(line(1, 1000, device=n))],
        payments=[pay],
        id=uid(9, 300 + n),
        folio=f"C-{n:04d}",
    )
