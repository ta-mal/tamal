"""#463 item 2 (proposed, the recommended default): a backdated order is checked against the menu of
the day the server receives it too, against the database.

The taco plate went from 120 to 130 pesos today (`DAY`). Pedro's tablet opens an order "yesterday"
and rings the plate at yesterday's 120: before #463 the push priced it on the order's business date
only and nothing was held. Now it is held `price_changed`, and the owner sees it in the review
list. The same order sent yesterday goes through, and so does today's order at 130.
"""

import datetime as dt
from collections.abc import Iterator

import psycopg
import pytest
from push_rig import Rig
from review_rig import DAY, OWNER, Review, review
from sales_rig import gap, on
from test_price_changed_db import PLATE, PRICE, _rung, menu

from mermia_api.pos import menu_prices

pytestmark = [pytest.mark.db]
__all__ = ["menu", "review"]

RISEN = 13000
YESTERDAY = DAY - dt.timedelta(days=1)


@pytest.fixture
def risen(menu: Rig, db_url: str) -> Iterator[Rig]:
    """The plate at 130 pesos from `DAY` on (120 before, the `menu` fixture's)."""
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        row = admin.execute(
            """insert into public.menu_item_price (tenant_id, location_id, menu_item_id,
                                                   price_gross, effective_from)
               values (%s, %s, %s, %s, %s) returning id""",
            (menu.tenant, menu.here, menu.item, RISEN, DAY),
        ).fetchone()
    assert row is not None
    try:
        yield menu
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (row[0],))


def test_a_backdated_order_at_yesterdays_price_is_held(review: Review, risen: Rig) -> None:
    order = _rung(risen, PLATE, by=risen.person("waiter"), day=YESTERDAY, hour=22)
    answer = risen.push(risen.devices[-1], orders=[order], sent=on(DAY, 8))
    assert PRICE in answer.results[0].flags
    assert gap(risen, order.id) == "held: price_changed"
    assert review.rows(OWNER)[order.id]["held_because"] == "price_changed"


def test_the_same_order_sent_yesterday_goes_through(review: Review, risen: Rig) -> None:
    order = _rung(risen, PLATE, by=risen.person("waiter"), day=YESTERDAY)
    answer = risen.push(risen.devices[-1], orders=[order], sent=on(YESTERDAY, 15))
    assert PRICE not in answer.results[0].flags
    assert gap(risen, order.id) is None


def test_a_late_order_at_a_price_that_did_not_change_goes_through(
    review: Review, menu: Rig
) -> None:
    """No rise: yesterday's order at 120 sent today (an offline tablet) is not held."""
    order = _rung(menu, PLATE, by=menu.person("waiter"), day=YESTERDAY, hour=22)
    answer = menu.push(menu.devices[-1], orders=[order], sent=on(DAY, 8))
    assert PRICE not in answer.results[0].flags
    assert gap(menu, order.id) is None


def test_todays_order_at_todays_price_goes_through(review: Review, risen: Rig) -> None:
    order = _rung(risen, RISEN, by=risen.person("waiter"), day=DAY)
    answer = risen.push(risen.devices[-1], orders=[order], sent=on(DAY, 15))
    assert PRICE not in answer.results[0].flags


def test_the_push_reads_the_prices_of_the_day_it_is_received(risen: Rig) -> None:
    order = _rung(risen, PLATE, by=risen.person("waiter"), day=YESTERDAY)
    prices = menu_prices.load(
        risen.conn, risen.devices[-1], [order], {}, lambda at: at.date(), today=DAY
    )
    assert prices.price_on(risen.item, YESTERDAY) == PLATE
    assert prices.price_on(risen.item, DAY) == RISEN


def test_the_days_read_include_the_day_received() -> None:
    assert menu_prices.days_of([], {}, lambda at: DAY, today=DAY) == {DAY}
