"""TM-291: what a stored POS order becomes in the sales facts (`sale_ticket`, `sale_line`,
`payment`), short of the database. Pure: the same order gives the same facts.

02-data-model section 3.3 ("From live orders to facts"); the readers are the MermIA views
(`app.v_ticket_days`, `app.v_item_sales_daily`, `app.cancellation_detail`), which take sales from
paid tickets and non-void lines, and add ticket and line discounts together.
"""

from decimal import Decimal as D
from uuid import UUID

from pos_documents import (
    MANAGER,
    WAITER,
    at,
    check,
    discount,
    edit,
    line,
    order,
    payment,
    reversal,
    uid,
    void,
    with_line,
)

from mermia_api.pos.sales_facts import TicketFacts, project
from tamal_contracts import pos as p
from tamal_contracts.common import MAX_CENTS
from tamal_contracts.money import tax_included


def closed(document: p.Order, t: float = 60) -> p.Order:
    return edit(document, t, status=p.OrderStatus.closed, closed_at=at(t))


def facts(document: p.Order) -> TicketFacts:
    projected = project(document)
    assert projected is not None
    return projected


def test_only_a_closed_or_cancelled_order_has_facts_merged_away_or_not() -> None:
    base = order([line(1, 2800)])
    assert project(base) is None  # open
    reopened = edit(closed(base), 90, status=p.OrderStatus.open, reopen_count=1)
    assert project(reopened) is None
    assert project(closed(base)) is not None
    # merged away with a live line or payment: by its status, so the money taken on it is never
    # lost (the database holds it; TM-291 round 4)
    merged_away = closed(base).model_copy(update={"merged_into_order_id": uid(9, 2)})
    assert facts(merged_away).status == "paid"
    # merged away and empty: by its status too, its voids kept and no sale; the database writes
    # them only when the order already had a ticket (TM-333)
    emptied = edit(base, 5, lines=with_line(base, base.lines[0].id, void=void(5)))
    gone = facts(closed(emptied).model_copy(update={"merged_into_order_id": uid(9, 2)}))
    assert (gone.status, gone.total, gone.payments) == ("paid", 0, ())
    assert [(x.is_void, x.net) for x in gone.lines] == [(True, 2800)]
    assert project(emptied.model_copy(update={"merged_into_order_id": uid(9, 2)})) is None  # open
    cancelled = edit(base, 30, status=p.OrderStatus.cancelled, cancelled_at=at(30))
    assert facts(cancelled).status == "cancelled"
    assert facts(cancelled).closed_at == at(30)


def test_a_paid_ticket_carries_the_order_totals_and_its_lines_add_up_to_them() -> None:
    base = order([line(1, 2800, qty="2"), line(2, 4500, t=1)], discount=discount("10"))
    document = closed(base)
    document = edit(document, 61, payments=[payment(1, document.totals.total, tip=1500)])
    got = facts(document)

    assert got.status == "paid"
    assert (got.total, got.tax, got.subtotal, got.tip) == (
        document.totals.total,
        document.totals.tax,
        document.totals.total - document.totals.tax,
        1500,
    )
    # the discount lives on the lines (own + share of the order's): never on the ticket too
    assert got.discount == 0
    assert sum(x.discount for x in got.lines) == document.totals.discount > 0
    assert sum(x.net for x in got.lines) == got.total
    assert sum(x.tax for x in got.lines) == got.tax
    assert [x.unit_price for x in got.lines] == [2800, 4500]  # with IVA, without modifiers
    assert [x.qty for x in got.lines] == [D("2"), D("1")]
    assert got.staff_id == WAITER
    assert got.opened_at == document.opened_at and got.closed_at == at(60)


def test_a_superseded_line_is_no_fact_and_a_voided_one_keeps_its_value() -> None:
    first, second, gone = line(1, 2800), line(2, 3000, t=1), line(3, 5000, t=2)
    replacement = line(4, 2800, qty="2", t=3).model_copy(update={"replaces_line_id": first.id})
    base = order([first, second, gone, replacement])
    discounted = with_line(base, gone.id, discount=discount("20"))
    voided = with_line(
        edit(base, 5, lines=discounted), gone.id, void=void(10, by=MANAGER, was_prepared=True)
    )
    document = closed(edit(base, 10, lines=voided))
    got = facts(document)

    by_id = {x.id: x for x in got.lines}
    assert set(by_id) == {second.id, gone.id, replacement.id}  # `first` was superseded
    v = by_id[gone.id]
    assert v.is_void and v.void_reason == "wrong_item" and v.voided_by == MANAGER
    assert (v.discount, v.net) == (1000, 4000)  # gross less its own discount
    assert v.tax == tax_included(4000, D("0.16"))
    live = [x for x in got.lines if not x.is_void]
    assert sum(x.net for x in live) == got.total == document.totals.total == 3000 + 5600


def test_a_reversed_payment_is_no_payment_and_its_tip_leaves_the_ticket() -> None:
    base = order([line(1, 2800)])
    kept, wrong = payment(1, 2800, tip=300), payment(2, 2800, tip=500, t=1, method="cash")
    wrong = wrong.model_copy(update={"reversal": reversal(5)})
    document = closed(edit(base, 6, payments=[wrong, kept]))
    got = facts(document)

    assert [(x.id, x.method, x.amount, x.tip) for x in got.payments] == [
        (kept.id, "card", 2800, 300)
    ]
    assert got.tip == 300


def test_a_cancelled_ticket_is_worth_what_was_cancelled() -> None:
    a, b = line(1, 2800), line(2, 4500, t=1)
    base = order([a, b])
    voided = edit(base, 5, lines=with_line(base, a.id, void=void(5)))
    document = edit(voided, 30, status=p.OrderStatus.cancelled, cancelled_at=at(30))
    got = facts(document)

    assert got.status == "cancelled"
    assert got.total == 2800 + 4500  # the voided line at its value plus the live one
    assert got.tax == sum(x.tax for x in got.lines)
    assert got.subtotal == got.total - got.tax
    assert got.discount == 0


def test_a_cancelled_tickets_sums_stop_at_the_money_cap() -> None:
    """#979: lines each inside the cap that together pass it (one per device) give a cancelled
    ticket whose total and tax stop at the cap, like the paid ones (#975)."""
    base = order([line(1, MAX_CENTS), line(2, MAX_CENTS, t=1), line(3, 1000, t=2)])
    got = facts(edit(base, 30, status=p.OrderStatus.cancelled, cancelled_at=at(30)))

    assert sum(x.net for x in got.lines) > MAX_CENTS  # the lines themselves are not touched
    assert got.total == MAX_CENTS
    assert got.tax == min(sum(x.tax for x in got.lines), MAX_CENTS)
    assert got.subtotal == got.total - got.tax
    assert got.tax <= MAX_CENTS


def test_the_ticket_takes_the_furthest_fiscal_status_of_its_checks() -> None:
    base = order(
        [line(1, 2800), line(2, 3000, check_n=2)],
        checks=[check(1, fiscal_status=p.FiscalStatus.requested), check(2)],
        split_mode=p.SplitMode.by_item,
    )
    assert facts(closed(base)).fiscal_status == "requested"
    assert facts(closed(order([line(1, 2800)]))).fiscal_status == "none"


def test_a_line_refunded_unit_by_unit_gives_back_exactly_its_own_iva() -> None:
    """#1687. Three at $10.03: $30.09, of which $4.15 is IVA (30.09 - 25.94). Each unit alone would
    give $1.38, $4.14 in all: the second takes the centavo."""
    sold = line(1, 1003, qty="3")
    paid = payment(1, 3009)
    document = edit(closed(order([sold])), 61, payments=[paid])
    refunds = [
        p.OrderEvent(
            id=uid(8, n), kind=p.OrderEventKind.dish_refunded, at=at(70 + n), by=WAITER,
            device_id=document.device_id, authorized_by=MANAGER,
            data=p.DishRefundData(
                payment_id=paid.id, shift_id=paid.shift_id, amount=1003, cycle=0,
                items=[p.RefundItem(line_id=sold.id, qty=D(1))],
            ).model_dump(mode="json"),
        )
        for n in (3, 1, 2)
    ]  # fmt: skip
    got = facts(document.model_copy(update={"events": [*document.events, *refunds]}))
    assert [(x.id, x.total, x.tax) for x in got.refunds] == [
        (uid(8, 1), -1003, -138), (uid(8, 2), -1003, -139), (uid(8, 3), -1003, -138),
    ]  # fmt: skip
    assert got.tax == 415 and [y.qty for x in got.refunds for y in x.lines] == [D(-1)] * 3
    # the bill's own facts do not change, and a cancelled one is no sale to take a refund from
    assert (got.total, got.lines[0].qty) == (3009, D(3))
    gone = document.model_copy(update={"status": p.OrderStatus.cancelled, "events": refunds})
    assert facts(gone).refunds == ()


def test_a_whole_bill_refund_takes_its_dishes_once_over_its_payments() -> None:
    """#1851: one part per payment, all naming every dish; each part is its payment's money and
    the dishes go with the first."""
    document = closed(
        order([line(1, 1003, qty="3")], payments=[payment(1, 2000), payment(2, 1009, t=1)])
    )
    sold, whole = document.lines[0], uid(7, 1)
    parts = [
        p.OrderEvent(
            id=uid(8, n), kind=p.OrderEventKind.dish_refunded, at=at(90), by=WAITER,
            device_id=document.device_id, authorized_by=MANAGER,
            data=p.DishRefundData(
                payment_id=paid.id, shift_id=paid.shift_id, amount=paid.amount, cycle=0,
                items=[p.RefundItem(line_id=sold.id, qty=D(3))], whole_bill_id=whole,
            ).model_dump(mode="json"),
        )
        for n, paid in enumerate(document.payments, 1)
    ]  # fmt: skip
    got = facts(document.model_copy(update={"events": [*document.events, *parts]}))
    assert [x.total for x in got.refunds] == [-2000, -1009]
    assert [(y.qty, y.net) for x in got.refunds for y in x.lines] == [(D(-3), -3009)]
    assert sum(x.tax for x in got.refunds) == -got.tax


def test_the_facts_do_not_depend_on_the_order_of_lines_and_payments() -> None:
    lines = [line(1, 2800), line(2, 4500, t=1), line(3, 1000, t=2)]
    pays = [payment(1, 5000), payment(2, 3300, t=1, method="cash")]
    one = closed(order(lines, payments=pays))
    other = one.model_copy(
        update={"lines": list(reversed(one.lines)), "payments": list(reversed(one.payments))}
    )
    assert project(one) == project(other)
    assert facts(one).as_json() == facts(other).as_json()


def test_the_json_for_the_database_carries_every_column() -> None:
    document = closed(order([line(1, 2800)], payments=[payment(1, 2800)]))
    data = facts(document).as_json()
    assert data["status"] == "paid"
    assert data["staff_id"] == str(WAITER)
    assert data["lines"][0]["qty"] == "1"  # decimals travel as text
    assert data["lines"][0]["voided_by"] is None
    assert data["payments"][0]["provider_ref"] is None
    assert set(data) == {
        "status", "opened_at", "closed_at", "channel", "table_label", "guests", "staff_id",
        "subtotal", "discount", "tax", "tip", "total", "fiscal_status", "lines", "payments",
        "refunds",
    }  # fmt: skip
    assert UUID(data["lines"][0]["id"]) == document.lines[0].id
    assert UUID(data["payments"][0]["id"]) == document.payments[0].id
