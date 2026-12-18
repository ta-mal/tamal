"""#473 (proposed, the recommended default: the issue's option A): a change of the tenant's default
tax rate no longer holds the correct sales of the days before it, against the database.

The restaurant sold at 16 % until the owner moved it to the border zone's 8 % on `DAY` at 10:00.
A tablet that was offline sends yesterday's order today, the taco plate at yesterday's 16 %: before
#473 the push checked it against today's default (8 %) and held it `price_changed`; now it goes
through. Today's order at 8 % goes through, and one at a rate of neither day is still held. Each
change of the rate is recorded once, by the database.
"""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal

import psycopg
import pytest
from psycopg.types.json import Jsonb
from push_rig import Rig
from review_rig import DAY, Review, review
from sales_rig import edited, gap, on
from test_price_changed_db import PLATE, PRICE, _rung, menu

from mermia_api.pos import menu_prices
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db]
__all__ = ["menu", "review"]

YESTERDAY = DAY - dt.timedelta(days=1)
IVA, BORDER = Decimal("0.16"), Decimal("0.08")


def _changes(admin: psycopg.Connection, rig: Rig) -> list[tuple[Decimal, Decimal]]:
    return admin.execute(
        """select rate_before, rate_after from public.tenant_tax_rate_change
           where tenant_id = %s order by created_at, id""",
        (rig.tenant,),
    ).fetchall()


@pytest.fixture
def border(menu: Rig, db_url: str) -> Iterator[Rig]:
    """The tenant at 16 % before `DAY` 10:00 and 8 % from then on."""
    with psycopg.connect(db_url, autocommit=True) as admin:
        row = admin.execute(
            "select settings from public.tenant where id = %s", (menu.tenant,)
        ).fetchone()
        assert row is not None
        saved = row[0]
        start = admin.execute("select clock_timestamp()").fetchone()
        assert start is not None
        admin.execute(
            """update public.tenant set settings = settings || '{"default_tax_rate": "0.16"}'
               where id = %s""",
            (menu.tenant,),
        )
        admin.execute(
            "delete from public.tenant_tax_rate_change where tenant_id = %s", (menu.tenant,)
        )
        admin.execute(
            """update public.tenant set settings = settings || '{"default_tax_rate": "0.08"}'
               where id = %s""",
            (menu.tenant,),
        )
        admin.execute(
            "update public.tenant_tax_rate_change set changed_at = %s where tenant_id = %s",
            (on(DAY, 10), menu.tenant),
        )
        try:
            yield menu
        finally:
            admin.execute(
                "update public.tenant set settings = %s where id = %s", (Jsonb(saved), menu.tenant)
            )
            admin.execute(
                "delete from public.tenant_tax_rate_change where tenant_id = %s", (menu.tenant,)
            )
            # Each rate change recorded the settings and every item for each location: drop
            # them, so no later check of the seed's sync log sees a settings row behind its head.
            admin.execute("set session_replication_role = replica")
            admin.execute(
                """delete from public.sync_change where tenant_id = %s
                   and entity_type in ('settings', 'menu_item') and at >= %s""",
                (menu.tenant, start[0]),
            )
            admin.execute("set session_replication_role = origin")


def _at(order: p.Order, rate: Decimal) -> p.Order:
    return edited(order, lines=[x.model_copy(update={"tax_rate": rate}) for x in order.lines])


def test_yesterdays_order_at_yesterdays_rate_sent_today_goes_through(
    review: Review, border: Rig
) -> None:
    """Today's order at the new 8 % goes through too, and a rate of neither day is still held."""
    waiter = border.person("waiter")
    late = _at(_rung(border, PLATE, by=waiter, day=YESTERDAY, hour=22), IVA)
    today = _at(_rung(border, PLATE, by=waiter, day=DAY, hour=6), BORDER)
    zero = _at(_rung(border, PLATE, by=waiter, day=YESTERDAY, hour=22), Decimal("0"))
    answer = border.push(border.devices[-1], orders=[late, today, zero], sent=on(DAY, 8))
    flags = {r.id: r.flags for r in answer.results}
    assert PRICE not in flags[late.id] and PRICE not in flags[today.id]
    assert gap(border, late.id) is None
    assert PRICE in flags[zero.id]
    assert gap(border, zero.id) == "held: price_changed"


def test_the_push_reads_each_days_default(border: Rig) -> None:
    order = _rung(border, PLATE, by=border.person("waiter"), day=YESTERDAY)
    prices = menu_prices.load(
        border.conn, border.devices[-1], [order], {}, lambda at: at.date(), today=DAY
    )
    assert prices.tax_rate_on is not None
    assert prices.tax_rate_on(border.item, YESTERDAY) == IVA
    assert prices.tax_rate_on(border.item, DAY) == BORDER


def test_a_change_before_the_cutoff_starts_with_the_business_day_before(
    border: Rig, db_url: str
) -> None:
    """Made at 03:00 on `DAY` (before the 05:00 cutoff), it is the business day before's."""
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(
            "update public.tenant_tax_rate_change set changed_at = %s where tenant_id = %s",
            (on(DAY, 3), border.tenant),
        )
    before = YESTERDAY - dt.timedelta(days=1)
    orders = [_rung(border, PLATE, by=border.person("waiter"), day=d) for d in (YESTERDAY, before)]
    prices = menu_prices.load(
        border.conn, border.devices[-1], orders, {}, lambda at: at.date(), today=DAY
    )
    assert prices.tax_rate_on is not None
    assert prices.tax_rate_on(border.item, YESTERDAY) == BORDER
    assert prices.tax_rate_on(border.item, before) == IVA


def test_a_change_back_is_read_day_by_day(border: Rig, db_url: str) -> None:
    """16 % until `DAY` 10:00, 8 % until two days later at 10:00, then 16 % again."""
    back = DAY + dt.timedelta(days=2)
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(
            """update public.tenant set settings = settings || '{"default_tax_rate": "0.16"}'
               where id = %s""",
            (border.tenant,),
        )
        admin.execute(
            """update public.tenant_tax_rate_change set changed_at = %s
               where tenant_id = %s and rate_after = 0.16""",
            (on(back, 10), border.tenant),
        )
    days = [YESTERDAY, DAY, DAY + dt.timedelta(days=1), back, back + dt.timedelta(days=1)]
    orders = [_rung(border, PLATE, by=border.person("waiter"), day=d) for d in days]
    prices = menu_prices.load(
        border.conn, border.devices[-1], orders, {}, lambda at: at.date(), today=back
    )
    assert prices.tax_rate_on is not None
    assert [prices.tax_rate_on(border.item, d) for d in days] == [IVA, BORDER, BORDER, IVA, IVA]


def test_each_change_is_recorded_once(border: Rig, db_url: str) -> None:
    with psycopg.connect(db_url, autocommit=True) as admin:
        assert _changes(admin, border) == [(IVA, BORDER)]
        admin.execute(
            """update public.tenant set settings = settings || '{"default_tax_rate": "0.080"}'
               where id = %s""",
            (border.tenant,),
        )
        assert _changes(admin, border) == [(IVA, BORDER)]
        admin.execute(
            """update public.tenant set settings = settings - 'default_tax_rate'
               where id = %s""",
            (border.tenant,),
        )
        assert _changes(admin, border) == [(IVA, BORDER), (BORDER, IVA)]
