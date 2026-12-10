"""#472: a cleared merge counts no ticket in the shift report, as in the day's sales.

Table 4 (A) paid 73.00 by card into the shift, then was merged into table 7 (B), where its
dishes were rung again; B paid the 31.00 left. A manager cleared A: the sales facts count its
lines in B and mark A's ticket `voids_only` (#457 item 3), so the day says one ticket. The
server passes those orders to the report (`voids_only`), and the report says one ticket too,
while A's 73.00 stays in the card money (`paid_not_in_sales`). Proposed, the recommended
default (`docs/decisions/pos-sync.md`, 2026-12-10, "The shift report counts a cleared merge as
no ticket, like the day's sales").
"""

from functools import partial

from pos_documents import at, edit, line, order, payment, shift, uid

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import counts_as_ticket, shift_report

THE_SHIFT = shift(1)
A, B = uid(9, 1), uid(9, 2)
_report = partial(shift_report, location_name="Centro", names={}, shifts=[], cash_movements=[])


def _closed(doc: p.Order, t: float = 100) -> p.Order:
    return edit(doc, t, status=p.OrderStatus.closed, closed_at=at(t))


def _orders() -> list[p.Order]:
    a = order(
        [line(1, 7300)],
        payments=[payment(1, 7300, shift_id=THE_SHIFT.id)],
        id=A,
        merged_into_order_id=B,
    )
    b = order(
        [line(1, 7300, device=2), line(2, 3100, device=2)],
        payments=[payment(1, 3100, device=2, shift_id=THE_SHIFT.id)],
        id=B,
        folio="A-0002",
    )
    return [_closed(a), _closed(b)]


def test_a_cleared_merge_is_no_ticket_but_its_payment_stays_in_the_money() -> None:
    orders = _orders()
    report = _report(THE_SHIFT, orders, voids_only={A})
    assert (report.orders_closed, report.net_sales) == (1, 10400)
    assert report.by_method == [
        p.MethodTotal(method=p.PaymentMethod.card, count=2, amount=7300 + 3100, tips=0)
    ]
    assert (report.paid_not_in_sales, report.sales_paid_elsewhere) == (7300, 0)


def test_without_the_servers_facts_a_merged_order_with_live_lines_is_a_ticket() -> None:
    """A tablet's own sum knows no clearance: A is held or not, its lines live, so a ticket."""
    report = _report(THE_SHIFT, _orders())
    assert (report.orders_closed, report.net_sales) == (2, 7300 + 10400)
    assert report.paid_not_in_sales == 0


def test_only_a_merged_away_order_can_be_left_out() -> None:
    """A `voids_only` mark on an order merged nowhere changes nothing: the facts mark only
    merged-away orders, and the report never trusts more than that."""
    a, b = _orders()
    assert not counts_as_ticket(a, voids_only={A})
    assert counts_as_ticket(a)
    assert counts_as_ticket(b, voids_only={B})
    report = _report(THE_SHIFT, [a, b], voids_only={A, B})
    assert report.orders_closed == 1
