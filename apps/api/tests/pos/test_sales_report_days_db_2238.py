"""TM-2238 against the database: `GET /v1/reports/sales?group_by=day`.

Each day's row is what the report of that day alone answers (to the centavo) and the total what
another grouping of the same days answers, over random bills: discounts, late discounts, reopened
and cancelled bills, reversed payments, dishes taken off after they were sent (whole and some
units), merged tables, dish refunds of earlier days and bills closed after midnight. The server
adds up the plain bills in SQL and reads only the others' documents, so this compares both."""

import datetime as dt
import random
from collections.abc import Callable
from decimal import Decimal as D
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from merge_rig import ended, merged, reopened, reversed_, void
from pairing_rig import CENTRO, OWNER
from pin_session_rig import error, pin_rig
from push_rig import Rig, at
from route_rig import auth
from sales_rig import admin, edited
from test_dish_refund_db_1679 import _bill
from test_qr_hold_repush_db import knows_qr  # noqa: F401 (fixture)
from test_sales_facts_refund_db import DAY, Shop, shop  # noqa: F401 (the fixture)

from mermia_api.v1 import sales_report as route
from tamal_contracts import pos as p
from tamal_contracts.finance import SalesReport
from tamal_pos_core.copy_of import stable_id

pytestmark = pytest.mark.db

PATH = "/v1/reports/sales"
FIRST = dt.date(2026, 12, 3)  # `at(0)`, a Thursday at 14:00
DAYS = 10
WEEK_ON = FIRST + dt.timedelta(days=7)  # 8 days from FIRST: the first period added up in SQL


def _report(shop: Shop, first: dt.date, last: dt.date, group_by: str) -> SalesReport:  # noqa: F811
    got = shop.get(PATH, str(first), str(last), group_by=group_by)
    return SalesReport.model_validate(got)


def _sent(shop: Shop, bill: p.Order, t: float) -> p.Order:  # noqa: F811
    return edited(bill, lines=[x.model_copy(update={"sent_at": at(t)}) for x in bill.lines])


def _opened(shop: Shop, t: float, **update: Any) -> p.Order:  # noqa: F811
    """A bill opened at minute `t` with its dishes sent, as `update` leaves it."""
    bill = _bill(
        shop.rig, shop.tablet, shop.cashier, shop.shift.id, t, opened_at=at(t),
        business_date=at(t).date(), guests=2,
    )  # fmt: skip
    bill = _sent(shop, edited(bill, **update), t)
    shop.push(bill, t)
    return bill


_UNPAID: dict[str, Any] = {"status": p.OrderStatus.open, "closed_at": None, "payments": []}


def _variant(shop: Shop, kind: str, t: float, rng: random.Random, last: p.Order | None) -> p.Order:  # noqa: F811
    """One bill of `kind` opened at minute `t`, pushed as the tablet would leave it."""
    later = t + 40
    who, device = shop.manager, shop.tablet
    if kind == "cancelled":  # everything sent, then taken off: cancelled, never sold
        bill = _opened(shop, t, **_UNPAID)
        lines = [void(x, who, at(later), "no_llego") for x in bill.lines]
        bill = ended(bill, "cancelled", at(later), by=who, device=device)
        bill = edited(bill, lines=lines, updated_at=at(later))
        shop.push(bill, later)
        return bill
    bill = shop.sell(t)
    if kind == "late_discount":
        off = p.Discount(
            kind=p.DiscountKind.percent, percent=D("25"), reason_code="promo", at=at(later), by=who,
            authorized_by=who,
        )  # fmt: skip
        clocks = bill.changed_at.model_copy(update={"discount": at(later)})
        bill = edited(bill, discount=off, changed_at=clocks, updated_at=at(later))
    elif kind == "reopened":
        event = p.OrderEvent(
            id=uuid4(), kind=p.OrderEventKind.reopened, at=at(later), by=who, device_id=device
        )
        bill = edited(
            bill, status=p.OrderStatus.open, closed_at=None, reopen_count=1,
            events=[*bill.events, event], updated_at=at(later),
        )  # fmt: skip
    elif kind == "reversed":
        gone = reversed_(bill.payments[0], who, at(later))
        bill = edited(bill, payments=[gone, *bill.payments[1:]], updated_at=at(later))
    elif kind == "voided":
        bill = _sent(shop, bill, t)
        bill = edited(
            bill, lines=[void(bill.lines[0], who, at(later), "no_llego"), bill.lines[1]],
            updated_at=at(later),
        )  # fmt: skip
    elif kind == "partly_voided":
        bill = _sent(shop, bill, t)
        first, other = bill.lines
        stays = first.model_copy(
            update={"id": uuid4(), "qty": first.qty - 1, "created_at": at(later),
                    "created_by": who}
        )  # fmt: skip
        taken = void(first, who, at(later), "no_llego")
        bill = edited(bill, lines=[taken, other, stays], updated_at=at(later))
    elif kind == "unsent_void":  # a correction of a ticket nobody cooked: no void
        bill = edited(
            bill, lines=[void(bill.lines[0], who, at(later), "no_llego"), bill.lines[1]],
            updated_at=at(later),
        )  # fmt: skip
    elif kind == "open_void":  # taken off a bill still open: not counted until it ends
        bill = _sent(shop, bill, t)
        bill = reopened(
            bill, who, device, at(later), status=p.OrderStatus.open, closed_at=None,
            lines=[void(bill.lines[0], who, at(later), "no_llego"), bill.lines[1]],
            updated_at=at(later),
        )  # fmt: skip
    elif kind == "merged" and last is not None:
        bill = merged(bill, last.id, who, device, at(later), updated_at=at(later))
    elif kind == "emptied" and last is not None:  # nothing left on it: no ticket
        lines = [void(x, who, at(later), "merged") for x in bill.lines]
        unpaid = [reversed_(x, who, at(later)) for x in bill.payments]
        bill = merged(
            bill, last.id, who, device, at(later), lines=lines, payments=unpaid,
            updated_at=at(later),
        )  # fmt: skip
    elif kind == "refunded":
        when = t + rng.randrange(0, 4) * DAY + 90
        items = [(rng.randrange(2), "1")]
        return shop.give_back(bill, items, when, tip=rng.choice((0, 750)), pay=0)
    else:
        return bill
    shop.push(bill, later)
    return bill


KINDS = ("plain", "plain", "late_discount", "reopened", "reversed", "voided", "partly_voided",
         "cancelled", "unsent_void", "open_void", "merged", "emptied", "refunded",
         "refunded")  # fmt: skip


def test_each_day_is_that_day_s_report_to_the_centavo(
    shop: Shop,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rng = random.Random(2238)
    last: p.Order | None = None
    for n in range(90):
        # 14:00 to 22:00, or after midnight (still the evening's business day)
        late = 11 * 60 if n % 5 == 0 else rng.randrange(8 * 60)
        t = rng.randrange(DAYS) * DAY + late + n / 100
        kind = KINDS[n % len(KINDS)]
        last = _variant(shop, kind, t, rng, last)
    shop.give_back(shop.sell(DAY + 1), [(0, "1")], 3 * DAY, pay=0)  # of an earlier day
    end = FIRST + dt.timedelta(days=DAYS - 1)

    by_day = _report(shop, FIRST, end, "day")
    days = [FIRST + dt.timedelta(days=i) for i in range(DAYS)]
    assert [r.key for r in by_day.rows] == [str(d) for d in days]
    for row, day in zip(by_day.rows, days, strict=True):
        alone = _report(shop, day, day, "hour").total
        assert row == alone.model_copy(
            update={"key": str(day), "label": str(day), "voids_count": 0, "voids_amount": 0}
        ), day
    # from the third day on: the refunds of bills sold before `start` come off all the same
    later_on = _report(shop, days[2], end, "day")
    assert later_on.rows == by_day.rows[2:]
    # the totals, against every bill's document read (as a period of up to 7 days is)
    with monkeypatch.context() as m:
        m.setattr(route, "MAX_DAYS", DAYS)
        assert by_day == _report(shop, FIRST, end, "day")
        assert later_on == _report(shop, days[2], end, "day")
    # the case really has what it says
    total = by_day.total
    assert total.voids_count and total.discounts and total.dish_refunds and total.tips
    held = shop.rows(
        "select count(*) from public.pos_sales_gap where tenant_id = %s", shop.rig.tenant
    )
    assert held[0][0] > 0, "some bill is held by the sales facts, and counts here all the same"


def _carried(shop: Shop, t: float) -> None:  # noqa: F811
    """A dish taken off a bill that is then joined into another, where the tablet writes the
    take-off again on the copy (#1539): one dish taken off, one void."""
    table = uuid4()  # a join carries between two bills of one table, fixed when each opens

    at_table: dict[str, Any] = {"table_id": table, "channel": p.OrderChannel.dine_in}
    # the bill that is joined away is still open, with nothing paid; the other one is a sale
    source = _opened(shop, t, **at_table, **_UNPAID)
    target = _opened(shop, t + 1, **at_table)
    who, device = shop.cashier, shop.tablet
    version = source.lines[0]

    def event(kind: str, at_: float, **data: Any) -> p.OrderEvent:
        return p.OrderEvent(
            id=uuid4(), kind=p.OrderEventKind(kind), at=at(at_), by=who, device_id=device,
            data={"automatic": True} | data,
        )  # fmt: skip

    def mark(at_: float, **data: Any) -> p.OrderEvent:
        return event("merged_in", at_, from_order_id=str(source.id), **data)

    def out(at_: float) -> p.OrderEvent:
        return event("merged_out", at_, into_order_id=str(target.id))

    taken = void(version, shop.manager, at(t + 10), "no_llego")
    source = edited(source, lines=[taken, source.lines[1]], updated_at=at(t + 10))
    shop.push(source, t + 10)

    copy_id = stable_id("line", version.id, target.id)
    copy = version.model_copy(
        update={"id": copy_id, "created_at": at(t + 20), "void": None,
                "check_id": target.checks[0].id}
    )  # fmt: skip
    entry = {"copy": str(copy_id), "dish": str(version.id), "line": str(version.id)}
    source = edited(
        source, merged_into_order_id=target.id, status=p.OrderStatus.cancelled,
        cancelled_at=at(t + 20), events=[*source.events, out(t + 20)], updated_at=at(t + 20),
    )  # fmt: skip
    target = edited(
        target, lines=[*target.lines, copy], updated_at=at(t + 20),
        events=[*target.events, mark(t + 20, line_count=1, copy_of=[entry])],
    )  # fmt: skip
    shop.push(source, t + 20)
    shop.push(target, t + 20)
    # the tablet writes the take-off again on the copy
    source = edited(source, events=[*source.events, out(t + 30)], updated_at=at(t + 30))
    carried = void(copy, who, at(t + 30), "no_llego")
    target = edited(
        target, lines=[carried if x.id == copy_id else x for x in target.lines],
        events=[*target.events, mark(t + 30, line_count=0, carried_take_offs=1)],
        updated_at=at(t + 30),
    )  # fmt: skip
    shop.push(source, t + 30)
    shop.push(target, t + 30)


def test_a_take_off_carried_by_a_join_counts_once_by_day(shop: Shop) -> None:  # noqa: F811
    _carried(shop, 0)
    hours = _report(shop, FIRST, FIRST, "hour").total
    assert hours.voids_count == 1, "the case ties the carry to its take-off"
    assert _report(shop, FIRST, WEEK_ON, "day").total == hours


def _between_reads(monkeypatch: pytest.MonkeyPatch, write: Callable[[], None]) -> list[bool]:
    """Run `write` once, right after the report's first read of the bills' lines."""
    real_cursor, ran = psycopg.Cursor.execute, [False]

    def cursor_execute(cur: Any, query: Any, *args: Any, **kwargs: Any) -> Any:
        got = real_cursor(cur, query, *args, **kwargs)
        if not ran[0] and "public.pos_order_line" in str(query) and "business_date" in str(query):
            ran[0] = True
            write()
        return got

    monkeypatch.setattr(psycopg.Cursor, "execute", cursor_execute)
    return ran


def test_a_push_landing_while_the_report_reads_is_all_in_or_all_out(
    shop: Shop,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bill = shop.sell(0)
    before = _report(shop, FIRST, WEEK_ON, "day")

    def write() -> None:  # a new sale, and a dish of the first one given back
        shop.sell(5)
        shop.give_back(bill, [(0, "1")], 20, pay=0)

    ran = _between_reads(monkeypatch, write)
    during = _report(shop, FIRST, WEEK_ON, "day")
    assert ran[0]
    monkeypatch.undo()
    after = _report(shop, FIRST, WEEK_ON, "day")
    assert after != before
    assert during in (before, after)


@pytest.mark.usefixtures("knows_qr")
def test_a_qr_payment_in_review_tips_nobody_by_day(shop: Shop) -> None:  # noqa: F811
    bill = shop.sell(0)
    qr = bill.payments[0].model_copy(
        update={"method": p.PaymentMethod.qr, "reference": "pi_forged", "tip": 900, "id": uuid4()}
    )
    shop.push(edited(bill, payments=[*bill.payments, qr]), 1)
    stored = shop.rows("select flags from public.pos_order where id = %s", bill.id)[0][0]
    assert "device_qr_fact" in stored
    hours = _report(shop, FIRST, FIRST, "hour").total
    assert _report(shop, FIRST, WEEK_ON, "day").total == hours


def test_seven_days_and_eight_say_the_same(shop: Shop) -> None:  # noqa: F811
    for t in (0, 5):
        shop.sell(t)
    week = _report(shop, FIRST, WEEK_ON - dt.timedelta(days=1), "day")
    longer = _report(shop, FIRST, WEEK_ON, "day")
    assert week.total.tickets == 2
    assert (longer.total, longer.rows[:-1]) == (week.total, week.rows)


def test_a_stored_bill_outside_the_contract_is_out_of_every_short_report(shop: Shop) -> None:  # noqa: F811
    shop.sell(0)
    broken = shop.sell(5)
    # one day and seven (the seed has bills of its own in the seven)
    firsts = (FIRST, FIRST - dt.timedelta(days=6))
    whole = {first: _report(shop, first, FIRST, "day").total for first in firsts}
    # changed by hand: a split with no check in it, which the contract refuses
    admin(shop.rig, "update public.pos_check set in_split = false where order_id = %s", broken.id)
    for first in firsts:
        totals = {
            group: _report(shop, first, FIRST, group).total
            for group in ("day", "hour", "staff", "item", "payment_method")
        }
        left = ((whole[first].tickets or 0) - 1, whole[first].net_sales - broken.totals.total)
        assert {(t.tickets, t.net_sales) for t in totals.values()} == {left}, totals


def test_a_year_is_asked_in_one_request_and_no_more(shop: Shop) -> None:  # noqa: F811
    bill = shop.sell(0)
    year = _report(shop, dt.date(2025, 12, 4), FIRST, "day")
    assert len(year.rows) == 365 and year.total.net_sales >= bill.totals.total
    assert year.rows[-1].net_sales == _report(shop, FIRST, FIRST, "hour").total.net_sales
    assert (year.rows[0].net_sales, year.rows[0].tickets) == (0, 0)
    longest = _report(shop, FIRST - dt.timedelta(days=365), FIRST, "day")
    assert len(longest.rows) == 366

    headers = shop.qr.bearer(OWNER)
    for group, days in (("day", 367), ("hour", 8), ("staff", 8), ("item", 8),
                        ("payment_method", 8)):  # fmt: skip
        start = FIRST - dt.timedelta(days=days - 1)
        answer = shop.qr.api.get(
            PATH, headers=headers,
            params={"group_by": group, "start": str(start), "end": str(FIRST),
                    "location_id": str(CENTRO)},
        )  # fmt: skip
        assert error(answer) == (422, "validation_error"), group


def test_a_manager_of_one_branch_asking_for_another_gets_404(rig: Rig, db_url: str) -> None:
    with pin_rig(rig, db_url) as pins:
        token = pins.staff_token(pins.session())  # a PIN session sees only its device's branch
        there = {"group_by": "day", "location_id": str(pins.rig.there)}
        assert error(pins.api.get(PATH, params=there, headers=auth(token))) == (404, "not_found")
