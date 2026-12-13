"""#384 (contract v0.12): a shift report's lists have a cap, and the totals stay whole.

`stray_payments`, `after_close` and `paid_into_closed` grow with every payment a tablet pushes
into a closed shift or into no shift of the location. Each lists at most
`SHIFT_REPORT_LIST_MAX` rows, still in its own order (`created_at` or `at`), and says how many
more it left out (`*_omitted`). A device sets every time, so the cap never keeps by time alone:
in `after_close` the kinds take turns (biggest first); the other lists keep the biggest amounts;
ties go to the earliest. Every number of the report still counts every payment.

Every number is worked out by hand in the comments.
"""

from uuid import UUID

from pos_documents import (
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


def test_a_flood_of_late_payments_never_pushes_a_refund_or_a_cancel_out() -> None:
    """Review of #384: a device sets every time, so 50 junk late payments timed right after the
    close must not hide a later refund or cancel."""
    flood = [_paid(i, 31 + i / 100, A.id) for i in range(N)]
    # a sale of A (paid by the close, at 10), refunded at 500 and then cancelled at 501
    pay = payment(900, 5000, method="cash", t=10, shift_id=A.id)
    sale = order([line(900, 5000)], payments=[pay], id=uid(9, 900), folio="A-0900")
    sale = edit(sale, 20, status=p.OrderStatus.closed, closed_at=at(20),
                events=[event(900, "closed", t=20)])  # fmt: skip
    refunded = pay.model_copy(update={"reversal": reversal(500)})
    cancelled = edit(sale, 501, payments=[refunded], status=p.OrderStatus.cancelled,
                     events=[*sale.events, event(901, "cancelled", t=501)])  # fmt: skip
    report = _report(A, [*flood, cancelled], [A])
    kinds = [c.kind for c in report.after_close]
    assert p.AfterCloseKind.refunded in kinds and p.AfterCloseKind.cancelled in kinds
    assert len(report.after_close) == MAX
    assert report.after_close_omitted == 2 * N + 2 - MAX
    # still by `at`: the refund and the cancel are the last two
    assert kinds[-2:] == [p.AfterCloseKind.refunded, p.AfterCloseKind.cancelled]
    # the refund was taken by the close: still in A's money, as counted
    assert report.expected_cash == 150000 + 5000 + N * 3000


def test_a_flood_of_refunded_late_payments_never_pushes_a_cancel_out() -> None:
    """Skeptic review of #384: late payments each refunded net 0 in the money but add `paid`,
    `closed` and `refunded` rows; the kinds take turns, so a cancel (amount 0) stays listed."""

    def refunded(i: int) -> p.Order:
        late = _paid(i, 31 + i / 100, A.id)
        back = late.payments[0].model_copy(update={"reversal": reversal(40 + i / 100)})
        return late.model_copy(update={"payments": [back]})

    flood = [refunded(i) for i in range(N)]
    sale = order([line(900, 5000)], id=uid(9, 900), folio="A-0900")
    sale = edit(sale, 20, status=p.OrderStatus.closed, closed_at=at(20),
                events=[event(900, "closed", t=20)])  # fmt: skip
    gone = edit(sale, 900, status=p.OrderStatus.cancelled,
                events=[*sale.events, event(901, "cancelled", t=900)])  # fmt: skip
    report = _report(A, [*flood, gone], [A])
    kinds = [c.kind for c in report.after_close]
    assert kinds[-1] is p.AfterCloseKind.cancelled  # kept, and still by `at`
    assert {k: kinds.count(k) for k in set(kinds)} == {
        p.AfterCloseKind.cancelled: 1,
        p.AfterCloseKind.refunded: 17,
        p.AfterCloseKind.paid: 16,
        p.AfterCloseKind.closed: 16,
    }
    assert report.after_close_omitted == 3 * N + 1 - MAX
    assert report.expected_cash == 150000  # every late payment was refunded


def _counted_sale(n: int, amount: int = 5000) -> p.Order:
    """Order 900 + n: `amount` cash into A at 10 (by the close: counted), closed at 20."""
    pay = payment(900 + n, amount, method="cash", t=10, shift_id=A.id)
    sale = order([line(900 + n, amount)], payments=[pay], id=uid(9, 900 + n),
                 folio=f"A-{900 + n:04d}")  # fmt: skip
    return edit(sale, 20, status=p.OrderStatus.closed, closed_at=at(20),
                events=[event(900 + n, "closed", t=20)])  # fmt: skip


def test_big_free_refunds_never_push_out_a_refund_of_counted_cash() -> None:
    """Reviews round 2 of #384: 53 late payments of 9,000.00, each refunded, cost nothing (in no
    money) and out-rank by amount; a refund of 50.00 the close counted is still listed, because
    a row about the counted money comes first."""

    def free(i: int) -> p.Order:
        late = _paid(i, 31 + i / 100, A.id)
        pay = late.payments[0].model_copy(update={"amount": 900000, "reversal": reversal(40)})
        return late.model_copy(update={"payments": [pay]})

    sale = _counted_sale(0)
    real = sale.model_copy(
        update={"payments": [sale.payments[0].model_copy(update={"reversal": reversal(500)})]}
    )
    report = _report(A, [*[free(i) for i in range(N)], real], [A])
    refunds = [c.payment_id for c in report.after_close if c.kind is p.AfterCloseKind.refunded]
    assert real.payments[0].id in refunds
    # the counted 50.00 stays in A's money (taken by the close); the free ones are in none
    assert report.expected_cash == 150000 + 5000


def test_junk_cancels_never_push_out_the_cancel_of_a_paid_sale() -> None:
    """A cancel has amount 0, so junk orders (no payment) closed before the close and cancelled
    right after it would win on time; the cancel of a sale paid into this drawer comes first."""

    def junk(i: int) -> p.Order:
        doc = order([], id=uid(9, i), folio=f"A-{i:04d}")
        doc = edit(doc, 20, status=p.OrderStatus.closed, closed_at=at(20),
                   events=[event(i, "closed", t=20)])  # fmt: skip
        return edit(doc, 31 + i / 100, status=p.OrderStatus.cancelled,
                    events=[*doc.events, event(1000 + i, "cancelled", t=31 + i / 100)])  # fmt: skip

    sale = _counted_sale(0)
    gone = edit(sale, 900, status=p.OrderStatus.cancelled,
                events=[*sale.events, event(1900, "cancelled", t=900)])  # fmt: skip
    report = _report(A, [*[junk(i) for i in range(2 * N)], gone], [A])
    assert len(report.after_close) == MAX
    assert gone.id in {c.order_id for c in report.after_close}


def _card_sale(i: int, amount: int, t: float = 10) -> p.Order:
    """Order `i`: `amount` by card into A at `t` (by the close: in A's money, not its cash)."""
    pay = payment(i, amount, method="card", t=t, shift_id=A.id)
    doc = order([line(i, amount)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
    return edit(doc, 20, status=p.OrderStatus.closed, closed_at=at(20),
                events=[event(i, "closed", t=20)])  # fmt: skip


def test_card_floods_never_push_out_a_row_about_counted_cash() -> None:
    """Skeptic round 3 of #384: card payments are in the drawer's money but not its expected
    cash, so junk card sales cancelled after the close, or big card payments refunded after it,
    cost nothing to the difference and must not out-rank a row about counted cash."""

    def cancelled(i: int) -> p.Order:
        s = _card_sale(i, 1)
        return edit(s, 31 + i / 100, status=p.OrderStatus.cancelled,
                    events=[*s.events, event(1000 + i, "cancelled", t=31 + i / 100)])  # fmt: skip

    cancels = [cancelled(i) for i in range(2 * N)]
    sale = _counted_sale(0)
    gone = edit(sale, 900, status=p.OrderStatus.cancelled,
                events=[*sale.events, event(1900, "cancelled", t=900)])  # fmt: skip
    report = _report(A, [*cancels, gone], [A])
    assert gone.id in {c.order_id for c in report.after_close}

    def refunded(s: p.Order) -> p.Order:
        back = s.payments[0].model_copy(update={"reversal": reversal(40)})
        return s.model_copy(update={"payments": [back]})

    big = [refunded(_card_sale(i, 900000)) for i in range(N)]
    real = sale.model_copy(
        update={"payments": [sale.payments[0].model_copy(update={"reversal": reversal(500)})]}
    )
    report = _report(A, [*big, real], [A])
    refunds = [c.payment_id for c in report.after_close if c.kind is p.AfterCloseKind.refunded]
    assert real.payments[0].id in refunds


def test_hiding_a_cancel_of_counted_cash_costs_as_much_cash_per_junk_row() -> None:
    """Skeptic round 3 of #384: among rows about counted cash, the biggest counted cash wins,
    so a cent of cash per junk order does not push out the cancel of a 50.00 cash sale."""

    def junk(i: int) -> p.Order:
        pay = payment(i, 1, method="cash", t=10, shift_id=A.id)
        doc = order([line(i, 1)], payments=[pay], id=uid(9, i), folio=f"A-{i:04d}")
        doc = edit(doc, 20, status=p.OrderStatus.closed, closed_at=at(20),
                   events=[event(i, "closed", t=20)])  # fmt: skip
        return edit(doc, 31 + i / 100, status=p.OrderStatus.cancelled,
                    events=[*doc.events, event(1000 + i, "cancelled", t=31 + i / 100)])  # fmt: skip

    sale = _counted_sale(0)
    gone = edit(sale, 900, status=p.OrderStatus.cancelled,
                events=[*sale.events, event(1900, "cancelled", t=900)])  # fmt: skip
    report = _report(A, [*[junk(i) for i in range(2 * N)], gone], [A])
    assert gone.id in {c.order_id for c in report.after_close}


def test_one_order_cancelled_and_reopened_many_times_never_pushes_a_real_cancel_out() -> None:
    """#418: every row of one order used to weigh the order's whole counted cash, so one order
    with 50.01 of cash, cancelled and reopened 60 times after the close, out-ranked the cancel
    of a 50.00 sale. Now only an order's latest row of each kind ranks with the counted cash;
    its older rows rank with the rest."""
    junk = _counted_sale(1, amount=5001)
    events = list(junk.events)
    for i in range(60):
        events.append(event(2000 + 2 * i, "cancelled", t=31 + i))
        events.append(event(2001 + 2 * i, "reopened", t=31.5 + i))
    junk = edit(junk, 200, status=p.OrderStatus.open, events=events)
    sale = _counted_sale(0)
    gone = edit(sale, 900, status=p.OrderStatus.cancelled,
                events=[*sale.events, event(1900, "cancelled", t=900)])  # fmt: skip
    report = _report(A, [junk, gone], [A])
    assert len(report.after_close) == MAX
    assert gone.id in {c.order_id for c in report.after_close}
    # the junk order's latest cancel and latest reopen are in the first tier: both are listed
    mine = [c for c in report.after_close if c.order_id == junk.id]
    assert {c.kind for c in mine} >= {p.AfterCloseKind.cancelled, p.AfterCloseKind.reopened}
    assert max(c.at for c in mine) == at(31.5 + 59)


def test_a_flood_of_small_strays_never_pushes_a_big_one_out() -> None:
    flood = [_paid(i, 1 + i / 100, UNKNOWN) for i in range(N)]
    big = _paid(900, 200, UNKNOWN)
    big = big.model_copy(
        update={"payments": [big.payments[0].model_copy(update={"amount": 900000})]}
    )
    report = _report(A, [*flood, big], [A])
    assert report.stray_payments[-1].order_id == uid(9, 900)  # kept, and still by `created_at`
    assert report.stray_payments_omitted == N + 1 - MAX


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
