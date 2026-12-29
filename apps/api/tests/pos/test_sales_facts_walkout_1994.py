"""#1994 (proposed, recommended default "fuga-gerente"): the sales facts of a bill a guest left
without paying ("Se fue sin pagar"), short of the database.

Mesa 1 owes $130.00 (a Gringa $85.00 and a Corona $45.00); $50.00 was paid in cash and the guest
left. The ticket is worth what was paid ($50.00, its IVA `walkout.sale_tax`) so the payments add
up to it; the lines keep every dish (cooked: units unchanged) and share the $80.00 out of their
money, so the dishes' sales add up to the ticket's too. Pure: the same bill gives the same facts.
"""

from decimal import Decimal as D
from uuid import UUID

from pos_documents import MANAGER, WAITER, at, edit, event, line, order, payment, void

from mermia_api.pos.sales_facts import TicketFacts, project
from tamal_contracts import pos as p
from tamal_pos_core.walkout import sale_tax


def _mesa(paid: int = 5000, *lines: p.OrderLine) -> p.Order:
    dishes = list(lines) or [line(1, 8500), line(2, 4500, item=1)]
    payments = [payment(1, paid, t=3, method="cash")] if paid else []
    return order(dishes, payments=payments, table_label="1")


def _walked_out(bill: p.Order, *, by: UUID | None = MANAGER, cycle: int = 0) -> p.Order:
    walk = event(50, "walked_out", t=9, by=WAITER, authorized_by=by, cycle=cycle)
    walk = walk.model_copy(update={"data": walk.data | {"amount": bill.totals.due}})
    closing = event(49, "closed", t=9, by=WAITER)
    return edit(bill, 9, status=p.OrderStatus.closed, closed_at=at(9),
                events=[*bill.events, closing, walk])  # fmt: skip


def _facts(bill: p.Order) -> TicketFacts:
    got = project(bill)
    assert got is not None
    return got


def test_the_ticket_is_worth_what_was_paid_and_the_dishes_stay_cooked() -> None:
    bill = _walked_out(_mesa())
    got = _facts(bill)
    assert (got.status, got.total, got.tax) == ("paid", 5000, sale_tax(bill))
    assert got.subtotal == got.total - got.tax
    assert sum(x.amount for x in got.payments) == got.total  # the database's check holds
    live = [x for x in got.lines if not x.is_void]
    assert [x.qty for x in live] == [D(1), D(1)]  # every dish cooked
    assert sum(x.net for x in live) == got.total  # the dishes' sales are the ticket's
    assert sum(x.tax for x in live) == got.tax
    # each dish keeps its share of what was paid ($85 and $45 of $130), its discount untouched
    assert [x.net for x in live] == [3269, 1731]
    assert [x.discount for x in live] == [0, 0]


def test_a_bill_with_nothing_paid_is_a_ticket_of_nothing_sold() -> None:
    got = _facts(_walked_out(_mesa(paid=0)))
    assert (got.total, got.tax, got.subtotal, got.payments) == (0, 0, 0, ())
    assert [(x.qty, x.net, x.tax) for x in got.lines] == [(D(1), 0, 0), (D(1), 0, 0)]


def test_a_voided_dish_stays_what_was_voided() -> None:
    gone = line(3, 9900, item=1).model_copy(update={"void": void(2)})
    got = _facts(_walked_out(_mesa(5000, line(1, 8500), line(2, 4500, item=1), gone)))
    (voided,) = [x for x in got.lines if x.is_void]
    assert voided.net == 9900
    assert sum(x.net for x in got.lines if not x.is_void) == 5000


def test_a_walkout_that_does_not_count_leaves_the_bill_as_it_is() -> None:
    """No manager named, or one of an earlier cycle: no walkout, the bill's whole total (the
    database then lists it, `payments_differ`, for a person)."""
    for bill in (_walked_out(_mesa(), by=None), _walked_out(_mesa(), cycle=1)):
        got = _facts(bill)
        assert (got.total, sum(x.net for x in got.lines)) == (13000, 13000)


def test_a_bill_paid_in_full_is_untouched() -> None:
    paid = edit(_mesa(13000), 9, status=p.OrderStatus.closed, closed_at=at(9))
    got = _facts(paid)
    assert (got.total, [x.net for x in got.lines]) == (13000, [8500, 4500])
