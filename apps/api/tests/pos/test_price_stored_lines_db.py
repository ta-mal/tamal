"""#517 (proposed, the recommended default), #536: against the database, the lines the server
holds of an order stored while its item was unknown are price-checked once the item is back,
even when the tablet leaves them out of its push.

Pedro rings the 120-peso taco plate while the item is off the catalog: the order is stored
`unknown_menu_item`, its line never price-checked. The owner turns the item back on. Pedro's
tablet then pushes the order again, with an edit and none of the stored lines: a line stored
at the menu price is not held, one stored at 20 pesos is. Undo `menu_prices.load`'s stored
lines and the second case stays green when it must not.
"""

from collections.abc import Iterator
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from review_rig import DAY, review
from sales_rig import edited, on
from test_price_changed_db import PLATE, PRICE, menu

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

pytestmark = [pytest.mark.db]
__all__ = ["menu", "review"]

UNKNOWN = p.SyncFlag.unknown_menu_item


def _item_on(db_url: str, item: UUID, active: bool) -> None:
    """Turn the item on or off the catalog, as the database owner with triggers off."""
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        admin.execute("update public.menu_item set is_active = %s where id = %s", (active, item))


@pytest.fixture
def off(menu: Rig, db_url: str) -> Iterator[Rig]:
    """The rig's item is off the catalog; it is back on when the test ends."""
    _item_on(db_url, menu.item, False)
    try:
        yield menu
    finally:
        _item_on(db_url, menu.item, True)


def _stored_while_off(rig: Rig, price: int) -> tuple[UUID, p.Order]:
    """Pedro's order of one plate at `price`, stored while the item is off the catalog."""
    tablet, pedro = rig.device(), rig.person("waiter")
    check = uuid4()
    plate = rig.line(tablet, check, pedro, price=price)
    order = rig.order(
        tablet, pedro, [plate.model_copy(update={"created_at": on(DAY, 13)})], check=check,
        opened_at=on(DAY, 13), business_date=DAY, updated_at=on(DAY, 13),
    )  # fmt: skip
    first = rig.push(tablet, orders=[order], sent=on(DAY, 13)).results[0]
    assert UNKNOWN in first.flags and PRICE not in first.flags, first  # never price-checked
    return tablet, order


def _pushed_again_without_its_lines(rig: Rig, tablet: UUID, order: p.Order) -> PushResult:
    """The same order after an edit, as a tablet sends it that leaves the stored lines out."""
    edit = edited(order, lines=[], updated_at=on(DAY, 14))
    return rig.push(tablet, orders=[edit], sent=on(DAY, 14)).results[0]


def test_a_stored_line_at_the_menu_price_is_not_held_when_the_item_is_back(
    off: Rig, db_url: str
) -> None:
    tablet, order = _stored_while_off(off, PLATE)
    _item_on(db_url, off.item, True)
    again = _pushed_again_without_its_lines(off, tablet, order)
    assert UNKNOWN not in again.flags and PRICE not in again.flags, again


def test_a_stored_line_below_the_menu_price_is_held_when_the_item_is_back(
    off: Rig, db_url: str
) -> None:
    tablet, order = _stored_while_off(off, 2000)
    _item_on(db_url, off.item, True)
    again = _pushed_again_without_its_lines(off, tablet, order)
    assert PRICE in again.flags and UNKNOWN not in again.flags, again
