"""#501 item 1 (proposed, the recommended default): the minimum weight of an item sold by weight is
dated, against the database.

The owner set arrachera's minimum to 0.1 kg on `DAY` at 10:00 (it had none). A tablet that was
offline rang a plate of 0.08 kg yesterday and sends it on `DAY`: it goes through. The same plate
rung on `DAY` is held. Each change is recorded once, by the database.
"""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal

import psycopg
import pytest
from push_rig import Rig, min_weight, sold_by_weight
from review_rig import DAY, Review, review
from sales_rig import gap, on
from test_price_changed_db import PLATE, PRICE, _rung, menu

from mermia_api.pos import menu_prices

pytestmark = [pytest.mark.db]
__all__ = ["menu", "review"]

YESTERDAY = DAY - dt.timedelta(days=1)
KG = Decimal("0.1")


def _changes(admin: psycopg.Connection, rig: Rig) -> list[Decimal | None]:
    return [
        r[0]
        for r in admin.execute(
            """select weight_before from public.menu_item_min_weight_change
               where menu_item_id = %s order by weight_before desc nulls first""",
            (rig.item,),
        ).fetchall()
    ]


@pytest.fixture
def weighed(menu: Rig, db_url: str) -> Iterator[Rig]:
    """The plate is sold by weight; its minimum went from none to 0.1 kg on `DAY` at 10:00."""
    sold_by_weight(db_url, menu.item, True)
    # Written as the other rig helpers write, with the triggers off: a real update would bump the
    # item's version and leave sync rows that other tests compare with the mock.
    min_weight(db_url, menu.item, KG)
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute(
            """insert into public.menu_item_min_weight_change
                 (tenant_id, menu_item_id, weight_before, changed_at) values (%s, %s, null, %s)""",
            (menu.tenant, menu.item, on(DAY, 10)),
        )
        try:
            yield menu
        finally:
            admin.execute(
                "delete from public.menu_item_min_weight_change where menu_item_id = %s",
                (menu.item,),
            )
    min_weight(db_url, menu.item, None)
    sold_by_weight(db_url, menu.item, False)


def test_yesterdays_light_plate_sent_today_goes_through_and_todays_is_held(
    review: Review, weighed: Rig
) -> None:
    waiter = weighed.person("waiter")
    late = _rung(weighed, PLATE, by=waiter, day=YESTERDAY, qty="0.08")
    today = _rung(weighed, PLATE, by=waiter, day=DAY, qty="0.08")
    answer = weighed.push(weighed.devices[-1], orders=[late, today], sent=on(DAY, 15))
    flags = {r.id: r.flags for r in answer.results}
    assert PRICE not in flags[late.id]
    assert PRICE in flags[today.id]
    assert gap(weighed, today.id) == "held: price_changed"


def test_the_push_reads_each_days_minimum(weighed: Rig) -> None:
    order = _rung(weighed, PLATE, by=weighed.person("waiter"), day=YESTERDAY)
    prices = menu_prices.load(
        weighed.conn, weighed.devices[-1], [order], {}, lambda at: at.date(), today=DAY
    )
    assert prices.min_weight_on is not None
    assert prices.min_weight_on(weighed.item, YESTERDAY) is None
    assert prices.min_weight_on(weighed.item, DAY) == KG


def test_each_change_is_recorded_once(weighed: Rig, db_url: str) -> None:
    """Real updates, with the triggers on, inside a transaction that is rolled back."""
    with psycopg.connect(db_url) as admin:
        assert _changes(admin, weighed) == [None]  # the fixture's own row
        admin.execute(
            "update public.menu_item set min_weight_kg = 0.100 where id = %s", (weighed.item,)
        )
        assert _changes(admin, weighed) == [None]
        admin.execute(
            "update public.menu_item set min_weight_kg = null where id = %s", (weighed.item,)
        )
        assert _changes(admin, weighed) == [None, KG]
        admin.rollback()
