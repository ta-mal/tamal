"""#1800 (proposed, recommended default "descuentos-en-corte"): the corte lists each discount and
courtesy with the bill, the reason, who gave it, who allowed it (the PIN holder), the amount and
the time, and sums them by reason so the subtotals add up to "Descuentos" and "Cortesías".

Waiter loop round 44: Marisol (MANAGER) gives Mesa 1 a 50 % staff meal on 4 beers ($180.00 to
$90.00). Mesa 2: Pedro (WAITER) gives 10 % off a dish and comps 1 of 2 Gringas, both with Luis's
(MANAGER) PIN, and $20.00 off the bill for a complaint. Mesa 3: a whole birthday courtesy.
Fixed clocks: `at(seconds)`."""

from decimal import Decimal
from functools import partial
from typing import Any

from pos_documents import MANAGER, WAITER, at, edit, event, line, order, payment, shift, uid
from test_shift_report import NAMES

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX
from tamal_pos_core.corte_discounts import discount_people
from tamal_pos_core.shift_report import shift_report

S1 = uid(8, 1)
_report = partial(shift_report, location_name="Centro", shifts=[shift(1)], names=NAMES)


def _off(
    kind: p.DiscountKind,
    reason: str,
    t: float,
    *,
    by: object = MANAGER,
    percent: str | None = None,
    amount: int | None = None,
    qty: int | None = None,
    authorized_by: object = None,
) -> p.Discount:
    return p.Discount.model_validate(
        {
            "kind": kind,
            "percent": None if percent is None else Decimal(percent),
            "amount": amount,
            "qty": qty,
            "reason_code": reason,
            "at": at(t),
            "by": by,
            "authorized_by": authorized_by,
        }
    )


def _closed(n: int, lines: list[p.OrderLine], paid: int, **header: Any) -> p.Order:
    pay = payment(n, paid, method="cash", t=30, shift_id=S1, device=n)
    return edit(
        order(lines, payments=[pay], id=uid(9, n), folio=f"C-{n:04d}", **header),
        40,
        status=p.OrderStatus.closed,
        closed_at=at(40),
        events=[event(1, "closed", t=40)],
    )


def _sent(one: p.OrderLine, discount: p.Discount | None = None) -> p.OrderLine:
    return one.model_copy(update={"sent_at": at(2), "discount": discount})


STAFF_MEAL = _off(p.DiscountKind.percent, "staff_meal", 5, percent="50")
TEN = _off(
    p.DiscountKind.percent, "promo", 6, by=WAITER, percent="10", authorized_by=MANAGER
)  # fmt: skip
ONE_OF_TWO = _off(p.DiscountKind.courtesy, "queja", 7, by=WAITER, qty=1, authorized_by=MANAGER)
COMPLAINT = _off(p.DiscountKind.amount, "queja", 8, by=WAITER, amount=2000, authorized_by=MANAGER)
BIRTHDAY = _off(p.DiscountKind.courtesy, "cumple", 9)


def _day() -> list[p.Order]:
    beers = _sent(line(1, 4500, "4", device=1))
    mesa1 = _closed(1, [beers], 9000, table_label="Mesa 1", discount=STAFF_MEAL)
    dish = _sent(line(1, 10000, device=2), TEN)  # $100.00, $10.00 off: $90.00
    gringas = _sent(line(2, 8500, "2", device=2), ONE_OF_TWO)  # one of $170.00 free: $85.00
    # $20.00 off the $175.00 left: $155.00
    mesa2 = _closed(2, [dish, gringas], 15500, table_label="Mesa 2", discount=COMPLAINT)
    cake = _sent(line(1, 4500, device=3), BIRTHDAY)
    mesa3 = _closed(3, [cake, _sent(line(2, 10000, device=3))], 10000, table_label="Mesa 3")
    return [mesa1, mesa2, mesa3]


def test_each_discount_is_listed_with_its_bill_reason_giver_approver_amount_and_time() -> None:
    report = _report(shift(1), _day(), [])
    rows = [
        (d.folio, d.table_label, d.name, d.kind, d.percent, d.amount, d.reason_code, d.by,
         d.authorized_by, d.at)
        for d in report.discount_items
    ]  # fmt: skip
    assert rows == [
        ("C-0001", "Mesa 1", None, p.DiscountKind.percent, Decimal("50"), 9000, "staff_meal",
         MANAGER, None, at(5)),
        ("C-0002", "Mesa 2", "Item 0", p.DiscountKind.percent, Decimal("10"), 1000, "promo",
         WAITER, MANAGER, at(6)),
        ("C-0002", "Mesa 2", None, p.DiscountKind.amount, None, 2000, "queja", WAITER, MANAGER,
         at(8)),
    ]  # fmt: skip
    assert [d.line_id for d in report.discount_items] == [None, uid(2, 1, 2), None]
    assert report.discount_items_omitted == 0
    # every person a row names is named
    assert {WAITER, MANAGER} <= set(report.staff_names)


def test_the_reasons_add_up_to_descuentos_and_cortesias() -> None:
    report = _report(shift(1), _day(), [])
    assert (report.discounts, report.courtesies) == (9000 + 11500 + 4500, 8500 + 4500)
    assert [(r.reason_code, r.count, r.amount) for r in report.discount_reasons] == [
        ("staff_meal", 1, 9000),
        ("queja", 1, 2000),
        ("promo", 1, 1000),
    ]
    assert [(r.reason_code, r.count, r.amount) for r in report.courtesy_reasons] == [
        ("queja", 1, 8500),
        ("cumple", 1, 4500),
    ]
    assert sum(r.amount for r in report.discount_reasons) + report.courtesies == report.discounts
    assert sum(r.amount for r in report.courtesy_reasons) == report.courtesies
    assert sum(d.amount for d in report.discount_items) == 12000


def test_a_courtesy_on_some_units_is_a_courtesy_with_its_units_and_its_table() -> None:
    report = _report(shift(1), _day(), [])
    assert [(c.folio, c.table_label, c.qty, c.amount, c.reason_code) for c in
            report.courtesy_items] == [
        ("C-0002", "Mesa 2", Decimal("1"), 8500, "queja"),
        ("C-0003", "Mesa 3", Decimal("1"), 4500, "cumple"),
    ]  # fmt: skip
    # the comped Gringa is never a discount row as well
    assert all(d.kind is not p.DiscountKind.courtesy for d in report.discount_items)


def test_the_server_names_whoever_gave_or_allowed_a_discount() -> None:
    """The server reads names only for the people it is told (`read_shift_report`)."""
    giver = uid(30, 1)
    mesa = _closed(7, [_sent(line(1, 10000, device=7))], 5000, discount=STAFF_MEAL)
    mesa = mesa.model_copy(update={"discount": STAFF_MEAL.model_copy(update={"by": giver})})
    assert discount_people([*_day(), mesa]) == {MANAGER, WAITER, giver}


def test_a_voided_dish_or_an_open_bill_gives_no_row() -> None:
    gone = _sent(line(1, 10000, device=4), TEN).model_copy(
        update={
            "void": p.LineVoid(at=at(9), by=WAITER, reason_code="wrong_item", was_prepared=False)
        }
    )
    kept = _sent(line(2, 5000, device=4))
    voided = _closed(4, [gone, kept], 5000)
    still_open = order([_sent(line(1, 10000, device=5), TEN)], id=uid(9, 5), folio="C-0005")
    report = _report(shift(1), [voided, still_open], [])
    assert report.discount_items == [] and report.discount_reasons == []
    assert report.discounts == 0


def test_past_the_cap_the_biggest_are_listed_and_the_reasons_still_count_all() -> None:
    many = []
    for n in range(SHIFT_REPORT_LIST_MAX + 3):
        bill = _sent(line(1, 10000 + 100 * n, device=10 + n))  # 10 % = $10.00 + 10 n
        off = _off(p.DiscountKind.percent, "promo", 5, percent="10")
        many.append(_closed(10 + n, [bill], 9000, discount=off))
    report = _report(shift(1), many, [])
    assert len(report.discount_items) == SHIFT_REPORT_LIST_MAX
    assert report.discount_items_omitted == 3
    # the three smallest are the ones left out
    assert min(d.amount for d in report.discount_items) == 1030
    assert [(r.count, r.amount) for r in report.discount_reasons] == [
        (SHIFT_REPORT_LIST_MAX + 3, report.discounts)
    ]
