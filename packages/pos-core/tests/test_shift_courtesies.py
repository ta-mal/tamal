"""#847 (proposed): the corte lists each courtesy with the person and the reason (#169's last
"done when"), not only their sum."""

from uuid import UUID

from pos_documents import MANAGER, WAITER, at, line, order, shift, uid, void
from test_shift_report import NAMES, _closed, _courtesy, _day, _pay, _report, _sent

from tamal_contracts import pos as p
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX


def _courtesy_order(
    n: int, price: int, *, authorized_by: UUID | None = None, t: float = 0
) -> p.Order:
    """A closed order of the shift with one courtesy line of `price`."""
    free = _courtesy(t).model_copy(update={"by": WAITER, "authorized_by": authorized_by})
    doc = order(
        [line(1, price, device=n).model_copy(update={"discount": free})],
        payments=[_pay(1, 1, device=n)],
        id=uid(9, 100 + n),
        folio=f"A-{100 + n}",
    )
    return _closed(doc)


def test_the_day_lists_its_courtesy_with_who_and_why() -> None:
    the_shift, orders, movements = _day()
    report = _report(the_shift, orders, movements, names=NAMES)
    assert report.courtesies == 3000
    assert report.courtesy_items == [
        p.CourtesyItem(
            order_id=uid(9, 2),
            folio="A-0002",
            line_id=uid(2, 2, 2),
            name="Item 0",
            qty=report.courtesy_items[0].qty,
            amount=3000,
            reason_code="cortesia",
            by=MANAGER,
            at=at(0),
        )
    ]
    assert report.courtesy_items_omitted == 0
    assert report.staff_names[MANAGER] == "Luis"


def test_the_manager_who_allowed_it_is_named_too() -> None:
    mine = shift(1)
    doc = _courtesy_order(1, 4000, authorized_by=MANAGER)
    report = _report(mine, [doc], [], names=NAMES)
    assert [(c.by, c.authorized_by) for c in report.courtesy_items] == [(WAITER, MANAGER)]
    assert {WAITER, MANAGER} <= set(report.staff_names)


def test_a_voided_or_unclosed_courtesy_is_not_listed_and_the_sum_agrees() -> None:
    mine = shift(1)
    gone = _courtesy_order(1, 4000)
    gone = gone.model_copy(
        update={
            "lines": [
                _sent(gone.lines[0]).model_copy(update={"void": void(5)}),
            ]
        }
    )
    report = _report(mine, [gone], [], names=NAMES)
    assert report.courtesy_items == []
    assert report.courtesies == 0


def test_more_than_fifty_courtesies_keep_the_biggest_and_count_the_rest() -> None:
    mine = shift(1)
    orders = [_courtesy_order(n, 1000 + n * 10, t=n) for n in range(1, SHIFT_REPORT_LIST_MAX + 2)]
    report = _report(mine, orders, [], names=NAMES)
    assert len(report.courtesy_items) == SHIFT_REPORT_LIST_MAX
    assert report.courtesy_items_omitted == 1
    # the smallest one (n = 1) is the one left out, and the rest stay in time order
    assert uid(9, 101) not in {c.order_id for c in report.courtesy_items}
    assert [c.at for c in report.courtesy_items] == sorted(c.at for c in report.courtesy_items)
    # the sum still counts every one
    assert report.courtesies == sum(o.lines[0].amounts.discount for o in orders)
    assert report.courtesies > sum(c.amount for c in report.courtesy_items)
