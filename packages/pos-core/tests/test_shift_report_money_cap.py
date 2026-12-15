"""#962 (security advisory of #954): a rogue tablet pushes payments whose amounts and tips are
each inside the cap, but together pass `MAX_CENTS`. The server never refuses a sale that
already happened (contract section 5), so the corte still builds: a sum stops at `MAX_CENTS`
(it reads "at least that much") and never raises."""

from pos_documents import WAITER, at, shift, uid
from test_shift_qr_in_review import MARK, _qr_order
from test_shift_report import NAMES, _closed, _pay, _report, _sent

from tamal_contracts import pos as p
from tamal_contracts.common import MAX_CENTS
from tamal_pos_core.money_cap import capped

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
    assert report.paid_not_in_sales <= MAX_CENTS
    assert report.sales_paid_elsewhere <= MAX_CENTS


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
