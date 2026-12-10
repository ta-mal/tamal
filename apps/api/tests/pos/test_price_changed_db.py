"""#310 (ERMO, 2026-12-10, "Flag any change"): a POS line charged at another price than the menu's
holds the sale for a manager's review, through the held-sales flow of #312/#349.

The rig's item gets a menu price of 120 pesos at `here` and loses the open-price mark the rig gives
it. Pedro, a waiter, rings the 120-peso taco plate at 20: the push stores the order flagged
`price_changed`, its sale stays out of the reports, and the owner (or a manager who took no part)
sees it in the review list and clears it. The same plate at 120 goes through; so does a fish
marked open price, at whatever the kitchen says today.
"""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig, open_price
from review_rig import DAY, LUPITA, OWNER, Review, error, review
from sales_rig import edited, found, gap, on, paid_order, ticket

from mermia_api.pos import menu_prices
from tamal_contracts import pos as p
from tamal_contracts import sales_review as s

pytestmark = [pytest.mark.db]
__all__ = ["review"]

PLATE = 12000  # the menu price, in centavos
PRICE = p.SyncFlag.price_changed
SINCE = dt.date(2027, 1, 1)


@pytest.fixture
def menu(review: Review, db_url: str) -> Iterator[Rig]:
    """The rig's item at 120 pesos at `here` from `SINCE`, not open price."""
    rig = review.rig
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        row = admin.execute(
            """insert into public.menu_item_price (tenant_id, location_id, menu_item_id,
                                                   price_gross, effective_from)
               values (%s, %s, %s, %s, %s) returning id""",
            (rig.tenant, rig.here, rig.item, PLATE, SINCE),
        ).fetchone()
    assert row is not None
    open_price(db_url, rig.item, False)
    try:
        yield rig
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (row[0],))
        open_price(db_url, rig.item, True)


def _rung(rig: Rig, price: int, *, by: UUID, day: dt.date = DAY) -> p.Order:
    """A paid order whose one line `by` rang at `price`; a cashier took the payment."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(day), price)
    return edited(order, lines=[x.model_copy(update={"created_by": by}) for x in order.lines])


def test_pedro_rings_the_plate_at_20_and_the_owner_sees_it_held(review: Review, menu: Rig) -> None:
    review.linked_staff(LUPITA)  # the manager, linked at the location, took no part in it
    pedro = menu.person("waiter")
    order = _rung(menu, 2000, by=pedro)
    answer = menu.push(menu.devices[-1], orders=[order])

    assert PRICE in answer.results[0].flags  # (and clock_skew: the rig's clock is 2026)
    assert gap(menu, order.id) == "held: price_changed"
    assert ticket(menu, order.id) is None  # a new order: nothing counts until it is cleared
    row = review.rows(OWNER)[order.id]
    assert (row["reason"], row["held_because"], row["action"]) == ("held", "price_changed", "clear")
    assert row["why_es"] == s.why_es(s.ReviewReason.held, s.HoldCause.price_changed)
    assert (row["total"], row["counted_total"], row["can_act"]) == (2000, None, True)
    assert review.rows(LUPITA)[order.id]["can_act"] is True

    assert review.clear(OWNER, order.id, row["change_seq"]).status_code == 200
    assert gap(menu, order.id) is None
    assert found(menu, order.id)["total"] == 2000  # approved as it stands


def test_a_manager_who_rang_the_price_may_not_clear_it(review: Review, menu: Rig) -> None:
    mine = review.linked_staff(LUPITA)
    order = _rung(menu, 2000, by=mine)
    menu.push(menu.devices[-1], orders=[order])
    seq = review.rows(OWNER)[order.id]["change_seq"]
    assert error(review.clear(LUPITA, order.id, seq)) == (
        403, "cannot_clear_own_hold", s.CANNOT_CLEAR_OWN_ES,
    )  # fmt: skip
    assert gap(menu, order.id) == "held: price_changed"
    assert review.clear(OWNER, order.id, seq).status_code == 200


def test_the_plate_at_its_menu_price_counts_at_once(review: Review, menu: Rig) -> None:
    order = _rung(menu, PLATE, by=menu.person("waiter"))
    assert PRICE not in menu.push(menu.devices[-1], orders=[order]).results[0].flags
    assert gap(menu, order.id) is None
    assert found(menu, order.id)["total"] == PLATE


def test_an_open_price_fish_goes_through_at_todays_price(
    review: Review, menu: Rig, db_url: str
) -> None:
    open_price(db_url, menu.item, True)  # the fish of the day: 380 pesos today
    order = _rung(menu, 38000, by=menu.person("waiter"))
    assert PRICE not in menu.push(menu.devices[-1], orders=[order]).results[0].flags
    assert gap(menu, order.id) is None
    assert found(menu, order.id)["total"] == 38000


def test_a_line_priced_off_its_days_menu_is_held(review: Review, menu: Rig) -> None:
    """The menu price is the one of the order's business date: the day before `SINCE` the plate
    was not 120 pesos at this location (another price, or none to compare with), so it is held."""
    order = _rung(menu, PLATE, by=menu.person("waiter"), day=SINCE - dt.timedelta(days=1))
    assert PRICE in menu.push(menu.devices[-1], orders=[order]).results[0].flags
    assert gap(menu, order.id) == "held: price_changed"


def test_the_push_reads_the_price_of_the_orders_day_and_the_mark(review: Review, menu: Rig) -> None:
    rig = menu
    order = _rung(rig, PLATE, by=rig.person("waiter"))
    rig.conn.execute("set local role service_role")
    prices = menu_prices.load(rig.conn, rig.devices[-1], [order], lambda at: DAY)
    rig.conn.rollback()
    assert prices.price_on(rig.item, DAY) == PLATE
    assert prices.price_on(rig.item, DAY + dt.timedelta(days=1)) is None  # not asked
    assert rig.item not in prices.open_price
