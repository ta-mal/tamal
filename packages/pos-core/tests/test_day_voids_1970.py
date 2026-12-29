"""#1970 (proposed, recommended default "anulaciones-del-dia"; waiter loop r90): a business day's
voids, one row each, for "Cancelaciones" in a manager's "Ventas de hoy" (`GET /v1/reports/voids`).

Ana rang a $45.00 beer on Mesa 2, it went to the bar, and she took it off with Marisol's PIN; the
bill was then paid. Each row says the dish, the units, the amount in centavos, the table, who took
it off, who allowed it, why and whether it was made, and the people are named. The voids are the
corte's (`corte_voids`): a dish taken off before any station got it is no void. Fixed clocks:
`at(seconds)` from 14:00 (UTC-6) on 2026-12-01.
"""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID

from pos_documents import LOC, T0, at, line, order, uid, void

from tamal_contracts import pos as p
from tamal_contracts.finance import VOIDS_REPORT_LIST_MAX, SalesGroupBy
from tamal_pos_core.corte_voids import kitchen_voids
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.day_voids import day_voids, people_of

ANA, MARISOL, NOBODY = UUID(int=15), UUID(int=16), UUID(int=17)
NAMES = {ANA: "Ana", MARISOL: "Marisol"}
DAY = T0.date()
ZONE = "America/Mexico_City"


def _mesa(n: int, *lines: p.OrderLine, closed: bool = True, day: dt.date = DAY,
          table: str | None = "Mesa 2") -> p.Order:  # fmt: skip
    header: dict[str, Any] = {
        "id": uid(9, n),
        "folio": f"A-{n:04d}",
        "business_date": day,
        "opened_by": ANA,
        "assigned_to": ANA,
        "table_label": table,
    }
    if closed:
        header |= {"status": p.OrderStatus.closed, "closed_at": at(900)}
    return order(list(lines), **header)


def _sent(n: int, price: int, **fields: Any) -> p.OrderLine:
    return line(n, price, by=ANA).model_copy(update={"sent_at": at(10), **fields})


def _beer(n: int = 1, t: float = 60, prepared: bool = False) -> p.OrderLine:
    gone = void(t, by=ANA, authorized_by=MARISOL, was_prepared=prepared)
    return _sent(n, 4500, void=gone)


def test_a_void_on_a_paid_bill_says_what_where_who_who_allowed_and_why() -> None:
    mesa2 = _mesa(1, _sent(2, 8500), _beer())
    report = day_voids([mesa2], location_id=LOC, start=DAY, end=DAY, names=NAMES)
    assert (report.count, report.amount, report.items_omitted) == (1, 4500, 0)
    [row] = report.items
    assert (row.folio, row.table_label, row.amount, row.qty) == ("A-0001", "Mesa 2", 4500, D(1))
    assert (row.by, row.authorized_by, row.reason_code, row.was_prepared) == (
        ANA, MARISOL, "wrong_item", False,
    )  # fmt: skip
    assert row.at == at(60)
    assert report.staff_names == {ANA: "Ana", MARISOL: "Marisol"}
    # the same voids the day's total counts (`kitchen_voids`, the corte's rule)
    assert kitchen_voids([mesa2], [mesa2]) == (report.count, report.amount)


def test_an_open_bill_s_void_shows_and_an_unsent_dish_taken_off_is_no_void() -> None:
    unsent = line(3, 2000, by=ANA).model_copy(update={"void": void(30, by=ANA)})
    open_one = _mesa(2, _beer(4, prepared=True), unsent, closed=False, table=None)
    report = day_voids([open_one], location_id=LOC, start=DAY, end=DAY, names=NAMES)
    assert [(r.line_id, r.table_label, r.was_prepared) for r in report.items] == [
        (uid(2, 4), None, True)
    ]


def test_an_open_bill_s_void_is_listed_before_the_day_s_sales_total_counts_it() -> None:
    """The list says a void as soon as it syncs; the sales total (`day_sales`, the corte's rule)
    counts a void only once its bill ended. Once every bill is closed the two agree."""
    open_one = _mesa(2, _beer(4), closed=False)
    paid = _mesa(1, _beer(1))
    report = day_voids([open_one, paid], location_id=LOC, start=DAY, end=DAY, names=NAMES)
    _, total = day_sales(
        [open_one, paid], group_by=SalesGroupBy.hour, start=DAY, end=DAY, timezone=ZONE
    )
    assert (report.count, report.amount) == (2, 9000)
    assert (total.voids_count, total.voids_amount) == (1, 4500)


def test_only_the_days_asked_oldest_first_and_unknown_people_say_so() -> None:
    today_late = _mesa(1, _beer(1, t=300))
    today_early = _mesa(2, _sent(5, 3000, void=void(100, by=NOBODY)))
    yesterday = _mesa(3, _beer(6), day=DAY - dt.timedelta(days=1))
    report = day_voids(
        [today_late, yesterday, today_early], location_id=LOC, start=DAY, end=DAY, names=NAMES
    )
    assert [r.line_id for r in report.items] == [uid(2, 5), uid(2, 1)]
    assert (report.count, report.amount) == (2, 7500)
    assert report.staff_names[NOBODY] == "?"


def test_a_long_day_keeps_the_most_recent_and_counts_the_rest() -> None:
    many = VOIDS_REPORT_LIST_MAX + 3
    lines = [_beer(n, t=n) for n in range(1, many + 1)]
    report = day_voids([_mesa(1, *lines)], location_id=LOC, start=DAY, end=DAY, names=NAMES)
    assert (report.count, report.amount, report.items_omitted) == (many, 4500 * many, 3)
    assert len(report.items) == VOIDS_REPORT_LIST_MAX
    assert report.items[0].line_id == uid(2, 4)


def test_people_of_names_who_took_off_and_who_allowed() -> None:
    assert people_of([_mesa(1, _beer(), _sent(2, 100))]) == {ANA, MARISOL}
