"""TM-2238 against the database: `GET /v1/reports/sales?group_by=day`.

Each day's row is what the report of that day alone answers (to the centavo) and the total what
another grouping of the same days answers, over random bills: discounts, late discounts, reopened
and cancelled bills, reversed payments, dishes taken off after they were sent (whole and some
units), merged tables, dish refunds of earlier days and bills closed after midnight. The server
adds up the plain bills in SQL and reads only the others' documents, so this compares both."""

import datetime as dt
import random
from decimal import Decimal as D
from uuid import uuid4

import pytest
from merge_rig import merged, reversed_, void
from pairing_rig import CENTRO, OWNER
from pin_session_rig import error, pin_rig
from push_rig import Rig, at
from route_rig import auth
from sales_rig import edited
from test_sales_facts_refund_db import DAY, Shop, shop  # noqa: F401 (the fixture)

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesReport

pytestmark = pytest.mark.db

PATH = "/v1/reports/sales"
FIRST = dt.date(2026, 12, 3)  # `at(0)`, a Thursday at 14:00
DAYS = 6


def _report(shop: Shop, first: dt.date, last: dt.date, group_by: str) -> SalesReport:  # noqa: F811
    got = shop.get(PATH, str(first), str(last), group_by=group_by)
    return SalesReport.model_validate(got)


def _sent(shop: Shop, bill: p.Order, t: float) -> p.Order:  # noqa: F811
    return edited(bill, lines=[x.model_copy(update={"sent_at": at(t)}) for x in bill.lines])


def _variant(shop: Shop, kind: str, t: float, rng: random.Random, last: p.Order | None) -> p.Order:  # noqa: F811
    """One bill of `kind` opened at minute `t`, pushed as the tablet would leave it."""
    bill = shop.sell(t)
    later = t + 40
    who, device = shop.manager, shop.tablet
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
         "merged", "emptied", "refunded", "refunded")  # fmt: skip


def test_each_day_is_that_day_s_report_to_the_centavo(shop: Shop) -> None:  # noqa: F811
    rng = random.Random(2238)
    last: p.Order | None = None
    for n in range(48):
        # 14:00 to 22:00, or after midnight (still the evening's business day)
        late = 11 * 60 if n % 5 == 0 else rng.randrange(8 * 60)
        t = rng.randrange(DAYS) * DAY + late + n / 100
        kind = KINDS[n % len(KINDS)]
        last = _variant(shop, kind, t, rng, last)
    end = FIRST + dt.timedelta(days=DAYS - 1)

    by_day = _report(shop, FIRST, end, "day")
    days = [FIRST + dt.timedelta(days=i) for i in range(DAYS)]
    assert [r.key for r in by_day.rows] == [str(d) for d in days]
    for row, day in zip(by_day.rows, days, strict=True):
        alone = _report(shop, day, day, "hour").total
        assert row == alone.model_copy(
            update={"key": str(day), "label": str(day), "voids_count": 0, "voids_amount": 0}
        ), day
    hours = _report(shop, FIRST, end, "hour").total
    assert by_day.total == hours
    # the case really has what it says
    total = by_day.total
    assert total.voids_count and total.discounts and total.dish_refunds and total.tips
    held = shop.rows(
        "select count(*) from public.pos_sales_gap where tenant_id = %s", shop.rig.tenant
    )
    assert held[0][0] > 0, "some bill is held by the sales facts, and counts here all the same"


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
