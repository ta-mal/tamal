"""#384 (contract v0.12): a shift report's lists have a cap, and the totals stay whole.

`stray_payments`, `after_close` and `paid_into_closed` grow with every payment a tablet pushes
into a closed shift or into no shift of the location. Each lists at most
`SHIFT_REPORT_LIST_MAX` rows, the earliest by its order (`created_at` or `at`), and says how many
more it left out (`*_omitted`). Every number of the report still counts every payment.

Every number is worked out by hand in the comments.
"""

from uuid import UUID

from pos_documents import at, edit, event, line, order, payment, shift, shift_close, uid

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX as MAX
from tamal_pos_core.shift_report import shift_report

EXTRA = 3
N = MAX + EXTRA
A = shift(1, close=shift_close(30, counted=150000))  # device 0, float 1,500.00, counted at 30
A2 = shift(2, opened_at=at(31))  # device 0, the register's next drawer, from 31
UNKNOWN = uid(8, 99)
"""A shift id no shift of the location has."""


def _report(s: p.Shift, orders: list[p.Order], shifts: list[p.Shift]) -> p.ShiftReport:
    return shift_report(s, orders, [], location_name="Centro", names={}, shifts=shifts)


def _paid(i: int, t: float, into: UUID, device: int = 1) -> p.Order:
    """Order `i`: 30.00 cash into `into` at `t` on `device`, closed a second later."""
    pay = payment(i, 3000, method="cash", t=t, device=device, shift_id=into)
    doc = order([line(i, 3000)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    closing = event(i, "closed", t=t + 1, device=device)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def test_stray_payments_list_the_earliest_and_say_how_many_more() -> None:
    orders = [_paid(i, 5 + i / 100, UNKNOWN) for i in range(N)]
    report = _report(A, orders, [A])
    assert len(report.stray_payments) == MAX
    assert report.stray_payments_omitted == EXTRA
    # the earliest by `created_at`
    assert [s.order_id for s in report.stray_payments] == [uid(9, i) for i in range(MAX)]
    # strays are in no number: the drawer is the float
    assert (report.expected_cash, report.by_method) == (150000, [])


def test_after_close_lists_the_earliest_and_the_money_counts_every_payment() -> None:
    # N late payments into A, no next drawer: each stays in A's money and A's `after_close`
    # has two rows for it (`paid` at t, then `closed` at t + 1): 2N rows
    orders = [_paid(i, 35 + i, A.id) for i in range(N)]
    report = _report(A, orders, [A])
    assert len(report.after_close) == MAX
    assert report.after_close_omitted == 2 * N - MAX
    assert report.after_close[0].at == at(35) and report.after_close[-1].at <= at(35 + MAX)
    # 1,500.00 + N x 30.00 in the drawer, whatever the list shows
    assert report.expected_cash == 150000 + N * 3000
    assert report.by_method == [
        p.MethodTotal(method=p.PaymentMethod.cash, count=N, amount=N * 3000, tips=0)
    ]
    assert report.difference == -N * 3000


def test_paid_into_closed_lists_the_earliest_and_the_next_drawer_counts_every_payment() -> None:
    # the same payments taken on the register (device 0) while A2 was open: A2's money
    orders = [_paid(i, 35 + i, A.id, device=0) for i in range(N)]
    report = _report(A2, orders, [A, A2])
    assert len(report.paid_into_closed) == MAX
    assert report.paid_into_closed_omitted == EXTRA
    assert [c.order_id for c in report.paid_into_closed] == [uid(9, i) for i in range(MAX)]
    assert report.expected_cash == 150000 + N * 3000
    closed = _report(A, orders, [A, A2])
    assert len(closed.after_close) == MAX and closed.after_close_omitted == 2 * N - MAX
    assert closed.expected_cash == 150000


def test_a_short_list_leaves_nothing_out() -> None:
    report = _report(A, [_paid(1, 35, A.id), _paid(2, 5, UNKNOWN)], [A])
    assert (len(report.after_close), report.after_close_omitted) == (2, 0)
    assert (len(report.stray_payments), report.stray_payments_omitted) == (1, 0)
    assert report.paid_into_closed_omitted == 0


def test_the_contract_refuses_a_longer_list() -> None:
    schema = p.ShiftReport.model_json_schema()["properties"]
    for name in ("stray_payments", "after_close", "paid_into_closed"):
        assert schema[name]["maxItems"] == MAX
        assert schema[f"{name}_omitted"]["minimum"] == 0
