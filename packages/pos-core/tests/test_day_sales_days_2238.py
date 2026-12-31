"""TM-2238: `group_by=day`. Each day's row is what the report of that day alone answers, and the
total is what any other grouping of the same days answers. A day's bills may come already added up
(`Summed`, the plain ones the server never reads)."""

import datetime as dt
import random
from typing import Any
from uuid import UUID

from pos_documents import at, discount, edit, event, line, void
from test_day_sales_refunds_2030 import ANA, BETO, DAY, NAMES, ZONE, _bill, _refund

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy, SalesReport, SalesRow
from tamal_pos_core.day_sales import Summed, day_sales

DAYS = 12
LAST = DAY + dt.timedelta(days=DAYS - 1)
CUTOFF = dt.time(5)


def _report(orders: list[p.Order], group: SalesGroupBy, first: dt.date, last: dt.date,
            **kw: Any) -> tuple[list[SalesRow], SalesRow]:  # fmt: skip
    return day_sales(
        orders, group_by=group, start=first, end=last, timezone=ZONE, names=NAMES,
        cutoff=CUTOFF, **kw,
    )  # fmt: skip


def _random_bills(seed: int) -> list[p.Order]:
    """Bills of `DAYS` days: discounts, late ones (paid more than sold), reopened ones left open,
    cancelled ones, sent dishes voided, refunds days later and bills closed after midnight."""
    rng = random.Random(seed)
    bills = []
    for n in range(1, 61):
        d = rng.randrange(DAYS)
        # 14:00 plus up to 14 hours: past midnight it is still the evening's business day
        t = d * 86400 + rng.randrange(14 * 3600)
        lines = [line(n * 10 + k, rng.randrange(1000, 20000), "2", t=t) for k in range(2)]
        lines = [x.model_copy(update={"sent_at": at(t)}) for x in lines]
        paid = sum(x.price * 2 for x in lines)
        bill = _bill(n, lines, [(paid, rng.choice((0, 1500)), rng.choice((ANA, BETO)))],
                     closed_t=t + 60, day=DAY + dt.timedelta(days=d))  # fmt: skip
        kind = rng.randrange(8)
        if kind == 0:  # a discount after it was paid
            bill = edit(bill, t + 90, discount=discount("25", t=t + 90))
        elif kind == 1:  # reopened and not closed again
            back = event(500 + n, "reopened", t=t + 90, cycle=1)
            bill = bill.model_copy(
                update={"status": p.OrderStatus.open, "closed_at": None, "reopen_count": 1,
                        "events": [*bill.events, back]}
            )  # fmt: skip
        elif kind == 2:
            bill = bill.model_copy(
                update={"status": p.OrderStatus.cancelled, "closed_at": None,
                        "cancelled_at": at(t + 60), "payments": []}
            )  # fmt: skip
        elif kind == 3:
            gone = bill.lines[0].model_copy(update={"void": void(t=t + 30)})
            bill = edit(bill, t + 30, lines=[gone, *bill.lines[1:]])
        if kind in (4, 5):
            later = t + rng.randrange(0, 9) * 86400 + 3600  # past a week it no longer counts
            bill = _refund(bill, n, [(bill.lines[1].id, "1")], t=later, tip=kind == 5)
        bills.append(bill)
    return bills


def _days() -> list[dt.date]:
    return [DAY + dt.timedelta(days=i) for i in range(DAYS)]


def test_each_day_is_that_day_s_report_and_the_total_is_the_range_s() -> None:
    for seed in range(30):
        bills = _random_bills(seed)
        rows, total = _report(bills, SalesGroupBy.day, DAY, LAST)
        assert [r.key for r in rows] == [str(d) for d in _days()]
        for row, day in zip(rows, _days(), strict=True):
            _, alone = _report(bills, SalesGroupBy.hour, day, day)
            assert row == alone.model_copy(
                update={"key": str(day), "label": str(day), "voids_count": 0, "voids_amount": 0}
            ), (seed, day)
        _, ranged = _report(bills, SalesGroupBy.hour, DAY, LAST)
        assert total == ranged, seed
        SalesReport(location_id=UUID(int=1), start=DAY, end=LAST, group_by=SalesGroupBy.day,
                    rows=rows, total=total)  # fmt: skip


def test_bills_given_already_added_up_count_as_their_documents_do() -> None:
    bills = _random_bills(7)
    plain: list[p.Order] = []
    rest: list[p.Order] = []
    summed: dict[dt.date, Summed] = {}
    for o in bills:
        simple = o.status is p.OrderStatus.closed and not any(
            e.kind is p.OrderEventKind.dish_refunded for e in o.events
        )
        (plain if simple else rest).append(o)
    for day in _days():
        _, t = _report([o for o in plain if o.business_date == day], SalesGroupBy.hour, day, day)
        summed[day] = Summed(
            tickets=t.tickets or 0, net_sales=t.net_sales, discounts=t.discounts,
            tips=t.tips or 0, voids_count=t.voids_count, voids_amount=t.voids_amount,
        )  # fmt: skip
    assert plain and rest
    assert _report(rest, SalesGroupBy.day, DAY, LAST, summed=summed) == _report(
        bills, SalesGroupBy.day, DAY, LAST
    )


def test_a_period_with_nothing_has_every_day_at_zero() -> None:
    rows, total = _report([], SalesGroupBy.day, DAY, LAST)
    assert len(rows) == DAYS
    assert {(r.net_sales, r.tickets, r.tips, r.dish_refunds) for r in [*rows, total]} == {
        (0, 0, 0, 0)
    }
