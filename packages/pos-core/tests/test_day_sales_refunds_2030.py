"""TM-2030 (proposed, recommended default; waiter loop r105): "Ventas de hoy" takes dish refunds off
as the corte's "Venta neta (con IVA)" does: the corte's `net_sales` less its `dish_refunds`.

The day's total, each hour and each waiter keep the sale in `net_sales` (as the corte does) and
say in `dish_refunds` what refunds gave back, so `net_sales - dish_refunds` is the screen's
"Vendido" and the rows add up to it. A refund is the corte's: each one the contract reads whose
payment is on its bill (over the rule or not), at the device's `amount` (never its tip), on the
business day of its own `at` (never before its bill's, as the back office dates it, #1687), in
the local hour of its `at`, and off the waiter who held the table when the payment it names
was taken (whom that payment's sale is credited to). Fixed clocks:
`at(seconds)` from 14:00 (UTC-6) on 2026-12-01.
"""

import datetime as dt
import random
from decimal import Decimal as D
from typing import Any
from uuid import UUID

from pos_documents import T0, at, discount, edit, event, line, order, payment, reversal, shift, uid

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy, SalesRow
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.dish_refund import refund_amount
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.whole_bill import whole_bill_plan

ANA, BETO = UUID(int=15), UUID(int=16)
NAMES = {ANA: "Ana", BETO: "Beto"}
MANAGER = UUID(int=13)
ZONE = "America/Mexico_City"
DAY = T0.date()
SHIFT_ID = shift().id
GRINGA, CORONA = 8500, 4500


def _bill(n: int, lines: list[p.OrderLine], pays: list[tuple[int, int, UUID]], *,
          closed_t: float = 10, day: dt.date = DAY) -> p.Order:  # fmt: skip
    """Bill `n` with `lines`, paid by `pays` (amount, tip, who took it) at `closed_t` into the
    day's shift, and closed then. Ana opened it."""
    base: dict[str, Any] = {
        "opened_by": ANA,
        "assigned_to": ANA,
        "business_date": day,
        "id": uid(9, n),
        "folio": f"A-{n:04d}",
    }
    payments = [
        payment(n * 10 + k, amount, t=closed_t, tip=tip, shift_id=SHIFT_ID).model_copy(
            update={"created_by": who}
        )
        for k, (amount, tip, who) in enumerate(pays)
    ]
    closing = {"status": p.OrderStatus.closed, "closed_at": at(closed_t)}
    ends = [event(n, "closed", t=closed_t, by=ANA)]
    return order(lines, payments=payments, events=ends, **(base | closing))


def _refund(doc: p.Order, n: int, items: list[tuple[UUID, str]], *, t: float = 60, pay: int = 0,
            tip: bool = False, amount: int | None = None,
            payment_id: UUID | None = None) -> p.Order:  # fmt: skip
    """`doc` with a dish refund of `items` at `at(t)` on its payment `pay` (the rule's amount, or
    `amount`; the payment's whole tip too when `tip`)."""
    asked = [(line_id, D(qty)) for line_id, qty in items]
    worth = refund_amount(doc, asked)
    assert worth is not None
    paid = doc.payments[pay]
    data = p.DishRefundData(
        payment_id=paid.id if payment_id is None else payment_id, shift_id=paid.shift_id,
        items=[p.RefundItem(line_id=line_id, qty=qty) for line_id, qty in asked],
        amount=worth if amount is None else amount, tip=paid.tip if tip else 0,
        cycle=doc.reopen_count,
    ).model_dump(mode="json")  # fmt: skip
    ev = event(100 + n, "dish_refunded", t=t, authorized_by=MANAGER)
    return doc.model_copy(update={"events": [*doc.events, ev.model_copy(update={"data": data})]})


def _sales(orders: list[p.Order], group_by: SalesGroupBy, day: dt.date = DAY,
           **kw: Any) -> tuple[list[SalesRow], SalesRow]:  # fmt: skip
    return day_sales(
        orders,
        group_by=group_by,
        start=day,
        end=day,
        timezone=ZONE,
        names=NAMES,
        item_refunds_by_date=group_by is SalesGroupBy.item,
        **kw,
    )


def _sold(row: SalesRow) -> int:
    """What the screen shows as "Vendido": the sale less what refunds gave back."""
    return row.net_sales - (row.dish_refunds or 0)


def _r105() -> p.Order:
    """Mesa 1 of round 105: 2 Gringa and 2 Corona ($260.00), half in cash by Ana ($130.00), half
    by card by Beto with a 15 % tip ($19.50), then one Gringa refunded on the card."""
    lines = [line(1, GRINGA, "2"), line(2, CORONA, "2", item=1)]
    bill = _bill(1, lines, [(13000, 0, ANA), (13000, 1950, BETO)])
    return _refund(bill, 1, [(lines[0].id, "1")], pay=1)


def test_a_dish_refund_comes_off_the_day_and_ventas_de_hoy_equals_the_corte_s_net() -> None:
    bill = _r105()
    report = shift_report(shift(), [bill], [], location_name="Centro", names=NAMES, shifts=[])
    for group in (SalesGroupBy.hour, SalesGroupBy.staff):
        rows, total = _sales([bill], group)
        assert (total.net_sales, total.dish_refunds, total.tickets) == (26000, GRINGA, 1)
        assert _sold(total) == report.net_sales - report.dish_refunds == 17500
        assert sum(_sold(r) for r in rows) == _sold(total)


def test_a_full_refund_of_a_bill_leaves_nothing_sold_and_keeps_its_ticket() -> None:
    lines = [line(1, GRINGA)]
    bill = _refund(_bill(1, lines, [(GRINGA, 0, ANA)]), 1, [(lines[0].id, "1")])
    rows, total = _sales([bill], SalesGroupBy.hour)
    assert (total.net_sales, total.dish_refunds, total.tickets, _sold(total)) == (
        GRINGA, GRINGA, 1, 0,
    )  # fmt: skip
    assert [(r.net_sales, r.dish_refunds, r.tickets) for r in rows] == [(GRINGA, GRINGA, 1)]


def test_a_partial_refund_takes_off_one_unit_s_share() -> None:
    lines = [line(1, GRINGA, "3")]
    bill = _refund(_bill(1, lines, [(3 * GRINGA, 0, ANA)]), 1, [(lines[0].id, "1")])
    _, total = _sales([bill], SalesGroupBy.hour)
    assert (total.dish_refunds, _sold(total)) == (GRINGA, 2 * GRINGA)


def test_a_tip_given_back_is_no_sale_and_no_longer_a_tip() -> None:
    lines = [line(1, GRINGA, "2")]
    bill = _bill(1, lines, [(2 * GRINGA, 1500, BETO)])
    refunded = _refund(bill, 1, [(lines[0].id, "1")], tip=True)
    report = shift_report(shift(), [refunded], [], location_name="C", names=NAMES, shifts=[])
    rows, total = _sales([refunded], SalesGroupBy.staff)
    assert (total.dish_refunds, _sold(total)) == (GRINGA, GRINGA)  # the tip is not in the sale
    assert _sold(total) == report.net_sales - report.dish_refunds
    assert total.tips == report.tips - report.dish_refund_tips == 0
    assert [(r.label, _sold(r), r.tips) for r in rows] == [("Ana", GRINGA, 0)]  # Ana's table


def test_a_tip_given_back_today_of_yesterday_s_bill_comes_off_today_s_tips() -> None:
    lines = [line(1, GRINGA)]
    yesterday = DAY - dt.timedelta(days=1)
    old = _bill(1, lines, [(GRINGA, 1500, ANA)], day=yesterday, closed_t=-86400)
    old = _refund(old, 1, [(lines[0].id, "1")], tip=True)  # today 14:01, its whole tip too
    today = _bill(2, [line(2, CORONA)], [(CORONA, 2000, ANA)])
    _, before = _sales([old, today], SalesGroupBy.hour, yesterday)
    assert before.tips == 1500  # what was seen yesterday stays
    rows, now = _sales([old, today], SalesGroupBy.staff)
    assert (now.tips, now.dish_refunds) == (500, GRINGA)
    assert [(r.label, r.tips) for r in rows] == [("Ana", 500)]


def test_method_tips_and_total_stop_at_zero_independently() -> None:
    yesterday = DAY - dt.timedelta(days=1)
    old = _bill(1, [line(1, GRINGA)], [(GRINGA, 1500, ANA)], day=yesterday, closed_t=-86400)
    old = _refund(old, 1, [(old.lines[0].id, "1")], tip=True)
    today = _bill(2, [line(2, 18000)], [(18000, 2000, ANA)])
    cash = today.payments[0].model_copy(update={"method": p.PaymentMethod.cash})
    today = today.model_copy(update={"payments": [cash]})

    rows, total = _sales([old, today], SalesGroupBy.payment_method)
    assert {r.key: r.tips for r in rows} == {"cash": 2000, "card": 0}
    assert total.tips == 500


def test_a_waiter_s_tips_stop_at_zero_when_an_earlier_tip_given_back_is_more() -> None:
    """Review round 2: Ana's $15.00 tip of yesterday given back today, Beto's $20.00 tip today.
    "Propinas" is the corte's $5.00; Ana's row cannot go below $0.00 (`tips` is never negative),
    so in this case the waiters' tips add up to more than the day's (a known residual)."""
    lines = [line(1, GRINGA)]
    yesterday = DAY - dt.timedelta(days=1)
    old = _bill(1, lines, [(GRINGA, 1500, ANA)], day=yesterday, closed_t=-86400)
    old = _refund(old, 1, [(lines[0].id, "1")], tip=True)
    beto = _bill(2, [line(2, CORONA)], [(CORONA, 2000, BETO)])
    beto = beto.model_copy(update={"opened_by": BETO, "assigned_to": BETO})
    rows, total = _sales([old, beto], SalesGroupBy.staff)
    assert total.tips == 500
    assert sorted((r.label, r.tips) for r in rows) == [("Ana", 0), ("Beto", 2000)]


def test_a_whole_bill_refund_on_two_payments_of_two_waiters_matches_the_corte() -> None:
    """#1851: "Devolver toda la cuenta" of r105's split bill handed from Ana to Beto between the
    two payments: one part per payment, each off the waiter of its payment, tip included."""
    lines = [line(1, GRINGA, "2"), line(2, CORONA, "2", item=1)]
    bill = _bill(1, lines, [(13000, 0, ANA), (13000, 1950, BETO)])
    to_beto = p.OrderEvent(
        id=uid(5, 91), kind=p.OrderEventKind.waiter_changed, at=at(20), by=ANA,
        device_id=UUID(int=20), data={"from": str(ANA), "to": str(BETO)},
    )  # fmt: skip
    cash, card = bill.payments
    card = card.model_copy(update={"created_at": at(30)})
    bill = bill.model_copy(
        update={"payments": [cash, card], "events": [*bill.events, to_beto], "closed_at": at(30)}
    )
    plan = whole_bill_plan(bill)
    assert plan is not None and len(plan.parts) == 2
    parts = []
    for k, part in enumerate(plan.parts):
        data = p.DishRefundData(
            payment_id=UUID(part.payment_id), shift_id=SHIFT_ID,
            items=[p.RefundItem(line_id=UUID(i), qty=q) for i, q in plan.items],
            amount=part.amount, tip=part.tip, cycle=0, whole_bill_id=uid(8, 1),
        ).model_dump(mode="json")  # fmt: skip
        ev = event(150 + k, "dish_refunded", t=60, authorized_by=MANAGER)
        parts.append(ev.model_copy(update={"data": data}))
    refunded = bill.model_copy(update={"events": [*bill.events, *parts]})
    report = shift_report(shift(), [refunded], [], location_name="C", names=NAMES, shifts=[])
    rows, total = _sales([refunded], SalesGroupBy.staff)
    assert total.dish_refunds == report.dish_refunds == 26000  # the bill once, not per part
    assert _sold(total) == report.net_sales - report.dish_refunds == 0
    assert total.tips == report.tips - report.dish_refund_tips
    assert sorted((r.label, r.dish_refunds) for r in rows) == [("Ana", 13000), ("Beto", 13000)]
    assert sum(_sold(r) for r in rows) == 0


def test_a_refunded_bill_reopened_later_keeps_the_refund_off_as_the_corte_does() -> None:
    """The corte counts a refund by its drawer, whatever its bill does next: reopened, the bill
    is no sale until it closes again, and the money given back still went."""
    bill = _r105()
    reopened = bill.model_copy(
        update={
            "status": p.OrderStatus.open,
            "closed_at": None,
            "reopen_count": 1,
            "events": [*bill.events, event(9, "reopened", t=120, cycle=1)],
        }
    )
    report = shift_report(shift(), [reopened], [], location_name="C", names=NAMES, shifts=[])
    rows, total = _sales([reopened], SalesGroupBy.hour)
    assert (total.net_sales, total.dish_refunds) == (report.net_sales, report.dish_refunds)
    assert _sold(total) == report.net_sales - report.dish_refunds == -GRINGA
    assert sum(_sold(r) for r in rows) == _sold(total)


def test_a_refund_an_hour_later_comes_off_the_hour_it_was_made() -> None:
    lines = [line(1, GRINGA, "2")]
    bill = _refund(_bill(1, lines, [(2 * GRINGA, 0, ANA)]), 1, [(lines[0].id, "1")], t=5400)
    rows, total = _sales([bill], SalesGroupBy.hour)
    assert [(r.key, r.net_sales, r.dish_refunds, r.tickets) for r in rows] == [
        ("2026-12-01T14:00", 2 * GRINGA, 0, 1),
        ("2026-12-01T15:00", 0, GRINGA, 0),  # 15:30: the refund's own hour
    ]
    assert sum(_sold(r) for r in rows) == _sold(total) == GRINGA


def test_a_refund_comes_off_the_waiter_of_the_payment_and_sorts_by_what_is_left() -> None:
    ana_lines, beto_lines = [line(1, 13000)], [line(2, 12000, "2")]
    ana = _bill(1, ana_lines, [(13000, 0, ANA)])
    beto = _bill(2, beto_lines, [(24000, 0, BETO)])
    beto = beto.model_copy(update={"opened_by": BETO, "assigned_to": BETO})
    beto = _refund(beto, 1, [(beto_lines[0].id, "1")])
    rows, total = _sales([ana, beto], SalesGroupBy.staff)
    assert [(r.label, r.net_sales, r.dish_refunds, _sold(r)) for r in rows] == [
        ("Ana", 13000, 0, 13000),  # Beto sold more, but less is left of it
        ("Beto", 24000, 12000, 12000),
    ]
    assert sum(_sold(r) for r in rows) == _sold(total) == 25000


def test_after_a_hand_over_the_refund_comes_off_who_held_the_table_at_its_payment() -> None:
    """Ana's table: the cash half paid at 14:00, then handed to Beto, who holds it at the close
    and takes the card half at 14:01. The Gringa refunded on the cash half comes off Ana, whose
    sale that payment was, not off Beto, who held the bill at the end."""
    lines = [line(1, GRINGA, "2"), line(2, CORONA, "2", item=1)]
    bill = _bill(1, lines, [(13000, 0, ANA), (13000, 1950, BETO)])
    to_beto = p.OrderEvent(
        id=uid(5, 90), kind=p.OrderEventKind.waiter_changed, at=at(20), by=ANA,
        device_id=UUID(int=20), data={"from": str(ANA), "to": str(BETO)},
    )  # fmt: skip
    cash, card = bill.payments
    card = card.model_copy(update={"created_at": at(30)})
    handed = bill.model_copy(
        update={"payments": [cash, card], "events": [*bill.events, to_beto], "closed_at": at(30)}
    )
    handed = _refund(handed, 1, [(lines[0].id, "1")], pay=0)
    rows, total = _sales([handed], SalesGroupBy.staff)
    assert [(r.label, r.net_sales, r.dish_refunds) for r in rows] == [
        ("Beto", 13000, 0),
        ("Ana", 13000, GRINGA),
    ]
    assert sum(_sold(r) for r in rows) == _sold(total) == 17500


def test_a_refund_counts_on_the_day_it_was_made_never_before_its_bill_s() -> None:
    lines = [line(1, GRINGA)]
    yesterday = DAY - dt.timedelta(days=1)
    bill = _bill(1, lines, [(GRINGA, 0, ANA)], day=yesterday, closed_t=-86400)
    refunded = _refund(bill, 1, [(lines[0].id, "1")])  # today 14:01
    _, before = _sales([refunded], SalesGroupBy.hour, yesterday)
    assert (before.net_sales, before.dish_refunds) == (GRINGA, 0)
    rows, today = _sales([refunded], SalesGroupBy.hour)
    assert (today.net_sales, today.dish_refunds, today.tickets) == (0, GRINGA, 0)
    assert [(r.key, r.dish_refunds) for r in rows] == [("2026-12-01T14:00", GRINGA)]
    # 2 a.m. is still the evening's business day with a 5 a.m. cutoff
    late = _refund(bill, 2, [(lines[0].id, "1")], t=12 * 3600)
    _, evening = _sales([late], SalesGroupBy.hour, cutoff=dt.time(5))
    assert evening.dish_refunds == GRINGA
    # a tablet clock behind the bill's day dates it on the bill's day (#1687's rule)
    slow = _refund(bill, 3, [(lines[0].id, "1")], t=-3 * 86400)
    _, kept = _sales([slow], SalesGroupBy.hour, yesterday)
    assert kept.dish_refunds == GRINGA


def test_a_refund_of_a_bill_older_than_the_corte_reads_is_left_out() -> None:
    lines = [line(1, GRINGA)]
    old = DAY - dt.timedelta(days=8)
    bill = _bill(1, lines, [(GRINGA, 0, ANA)], day=old, closed_t=-8 * 86400)
    refunded = _refund(bill, 1, [(lines[0].id, "1")])
    for group in (
        SalesGroupBy.hour,
        SalesGroupBy.staff,
        SalesGroupBy.item,
        SalesGroupBy.payment_method,
    ):
        assert _sales([refunded], group)[0] == []
        within = refunded.model_copy(update={"business_date": old + dt.timedelta(days=1)})
        rows, total = _sales([within], group)
        assert total.dish_refunds == GRINGA
        assert sum(_sold(r) for r in rows) == -GRINGA


def test_the_corte_s_refunds_an_over_one_at_its_amount_one_of_an_unknown_payment_not() -> None:
    lines = [line(1, GRINGA, "2")]
    bill = _bill(1, lines, [(2 * GRINGA, 0, ANA)])
    over = _refund(bill, 1, [(lines[0].id, "1")], amount=GRINGA + 100)
    stray = _refund(over, 2, [(lines[0].id, "1")], payment_id=uid(6, 999), t=70)
    report = shift_report(shift(), [stray], [], location_name="C", names=NAMES, shifts=[])
    _, total = _sales([stray], SalesGroupBy.hour)
    assert total.dish_refunds == report.dish_refunds == GRINGA + 100
    rows, items = _sales([stray], SalesGroupBy.item)
    assert items == total
    assert [(r.label, r.units, _sold(r)) for r in rows] == [
        ("Item 0", D(2), 17000),
        ("Sin platillo", D(0), -8600),
    ]


def test_a_day_with_no_refund_says_none_and_the_dishes_say_their_refunds() -> None:
    bill = _bill(1, [line(1, GRINGA)], [(GRINGA, 0, ANA)])
    rows, total = _sales([bill], SalesGroupBy.hour)
    assert total.dish_refunds == 0 and [r.dish_refunds for r in rows] == [0]
    _, items = _sales([_r105()], SalesGroupBy.item)
    assert (items.net_sales, items.dish_refunds) == (26000, GRINGA)


def test_refund_follows_its_named_card_payment_and_its_own_business_day() -> None:
    yesterday = DAY - dt.timedelta(days=1)
    old = _bill(
        1,
        [line(1, GRINGA, "2")],
        [(GRINGA, 0, ANA), (GRINGA, 900, ANA)],
        day=yesterday,
        closed_t=-86400,
    )
    cash, card = old.payments
    old = old.model_copy(
        update={"payments": [cash.model_copy(update={"method": p.PaymentMethod.cash}), card]}
    )
    old = _refund(old, 1, [(old.lines[0].id, "1")], pay=1, tip=True, t=12 * 3600)
    today = _bill(2, [line(2, 18000, item=1)], [(18000, 2000, ANA)])
    bills = [old, today]
    before, total = _sales(bills, SalesGroupBy.payment_method, yesterday, cutoff=dt.time(5))
    assert [_sold(r) for r in before] == [8500, 8500]
    assert (total.tips, _sold(total)) == (900, 17000)
    rows, total = _sales(bills, SalesGroupBy.payment_method, cutoff=dt.time(5))
    assert [(r.key, r.net_sales, r.dish_refunds, r.tips) for r in rows] == [
        ("card", 18000, 8500, 1100)
    ]
    assert (total.tips, _sold(total)) == (1100, 9500)
    rows, total = _sales([old], SalesGroupBy.payment_method, cutoff=dt.time(5))
    assert [(r.key, r.tickets, _sold(r), r.tips) for r in rows] == [("card", 0, -8500, 0)]


def test_all_four_tables_of_a_day_with_a_card_refund_from_yesterday() -> None:
    yesterday = DAY - dt.timedelta(days=1)
    old = _bill(1, [line(1, GRINGA)], [(GRINGA, 0, ANA)], day=yesterday, closed_t=-86400)
    old = _refund(old, 1, [(old.lines[0].id, "1")], t=3600)
    today = _bill(2, [line(2, 18000, item=1)], [(18000, 2000, ANA)])
    cash = today.payments[0].model_copy(
        update={"method": p.PaymentMethod.cash, "tendered": 50000, "change": 30000}
    )
    bills = [old, today.model_copy(update={"payments": [cash]})]
    expected = {
        SalesGroupBy.hour: [("14:00", 18000), ("15:00", -8500)],
        SalesGroupBy.staff: [("Ana", 9500)],
        SalesGroupBy.item: [("Item 1", 18000), ("Item 0", -8500)],
        SalesGroupBy.payment_method: [("Efectivo", 18000), ("Tarjeta", -8500)],
    }
    for group, amounts in expected.items():
        rows, total = _sales(bills, group)
        assert [(r.label, _sold(r)) for r in rows] == amounts
        assert (total.net_sales, total.dish_refunds, total.tips, total.tickets) == (
            18000,
            8500,
            2000,
            1,
        )
        assert sum(_sold(r) for r in rows) == _sold(total) == 9500
        before, first = _sales(bills, group, yesterday)
        assert sum(_sold(r) for r in before) == _sold(first) == 8500
    dishes, _ = _sales(bills, SalesGroupBy.item)
    assert [(r.units, r.net_sales, r.dish_refunds) for r in dishes] == [
        (D(1), 18000, 0),
        (D(0), 0, 8500),
    ]


def test_random_days_reconcile_every_group_to_the_centavo() -> None:
    rng = random.Random(2237)
    groups = (SalesGroupBy.hour, SalesGroupBy.staff, SalesGroupBy.item, SalesGroupBy.payment_method)
    for sample in range(100):
        bills = []
        sales = refunds = tips = tips_back = tickets = 0
        for n in range(1, rng.randint(8, 22)):
            kind = rng.choice(("mixed", "mixed", "reversed", "review", "open", "refund", "old"))
            age = rng.randint(1, 7) if kind == "old" else 0
            t = rng.randrange(3600) - age * 86400
            doc = order(
                [
                    line(n, rng.randint(501, 20000), "3", item=rng.randrange(5)),
                    line(100 + n, rng.randint(101, 5000), item=rng.randrange(5)),
                ],
                id=uid(9, n),
                business_date=DAY - dt.timedelta(days=age),
                opened_by=rng.choice([ANA, BETO]),
                discount=discount(str(rng.randrange(1, 30))),
            )
            amount = doc.totals.total
            first = rng.randint(1, amount // 2)
            tip = rng.randrange(1, 600)
            change = rng.randrange(10000)
            cash = payment(n * 2, first, method="cash", t=t).model_copy(
                update={"tendered": first + change, "change": change}
            )
            second = payment(
                n * 2 + 1,
                amount - first,
                method="qr" if kind == "review" else "card",
                t=t + 1,
                tip=tip,
            )
            if kind == "reversed":
                second = second.model_copy(update={"reversal": reversal(t + 3)})
            elif kind == "review":
                doc = doc.model_copy(update={"flags": [p.SyncFlag.device_qr_fact]})
            elif not age:
                tips += tip
            doc = edit(doc, t + 2, payments=[cash, second])
            if kind != "open":
                doc = edit(
                    doc,
                    t + 3,
                    status=p.OrderStatus.closed,
                    closed_at=at(t + 3),
                    events=[event(n, "closed", t=t + 3)],
                )
                if not age:
                    tickets += 1
                    sales += amount
            if kind in ("old", "refund"):
                give_tip = rng.choice([True, False])
                doc = _refund(
                    doc,
                    n,
                    [(doc.lines[0].id, "1")],
                    pay=1,
                    t=rng.randrange(4000, 40000),
                    tip=give_tip,
                )
                # The first of three units gets the extra centavo if there is one.
                refunds += (doc.lines[0].amounts.net + 2) // 3
                tips_back += tip if give_tip else 0
            bills.append(doc)
        rng.shuffle(bills)
        for group in groups:
            rows, total = _sales(bills, group, cutoff=dt.time(5))
            assert (total.net_sales, total.dish_refunds, total.tickets, total.tips) == (
                sales,
                refunds,
                tickets,
                max(0, tips - tips_back),
            ), (sample, group)
            assert sum(r.net_sales for r in rows) == sales, (sample, group)
            assert sum(_sold(r) for r in rows) == _sold(total) == sales - refunds, (sample, group)
