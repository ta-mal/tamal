"""#1539 items 4 and 7: the push reads the server's own receipt of a line's void
(`pos_order_line.void_received_at`) and of a `merged_in` event (`created_at`), never the stamps a
tablet wrote, for its own location only (`push_store.load_fold_receipts`)."""

import datetime as dt
from uuid import uuid4

import pytest
from push_rig import Rig, at

from mermia_api.pos import push_store
from tamal_contracts import pos as p

pytestmark = pytest.mark.db


def _db_now(rig: Rig) -> dt.datetime:
    """The database's clock, read in a transaction of its own."""
    row = rig.conn.execute("select clock_timestamp()").fetchone()
    rig.conn.rollback()
    assert row is not None
    stamp: dt.datetime = row[0]
    return stamp


def test_a_void_stamped_by_a_fast_clock_is_received_by_the_servers(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    check = uuid4()
    dish = rig.line(tablet, check, waiter).model_copy(update={"sent_at": at(1)})
    order = rig.order(tablet, waiter, [dish], check=check)
    rig.push(tablet, orders=[order], sent=at(2))
    voids, _ = push_store.load_fold_receipts(rig.conn, tablet, [order.id])
    rig.conn.rollback()
    assert voids == {}
    # The tablet's clock runs an hour ahead of the server's.
    off = p.LineVoid(at=at(65), by=waiter, reason_code="wrong_item", was_prepared=False)
    taken = order.model_copy(update={"lines": [dish.model_copy(update={"void": off})]})
    # on the database's clock, which stamps the receipt: this Mac's runs milliseconds apart from it
    # (#1701)
    before = _db_now(rig)
    rig.push(tablet, orders=[taken], sent=at(5))
    voids, _ = push_store.load_fold_receipts(rig.conn, tablet, [order.id])
    rig.conn.rollback()
    assert set(voids) == {dish.id}
    assert before <= voids[dish.id] <= _db_now(rig)
    assert voids[dish.id] != off.at
    # Pushed again later: the receipt stays the first one.
    rig.push(tablet, orders=[taken], sent=at(9))
    again, _ = push_store.load_fold_receipts(rig.conn, tablet, [order.id])
    rig.conn.rollback()
    assert again == voids


def test_another_locations_receipts_are_not_read(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    check = uuid4()
    off = p.LineVoid(at=at(3), by=waiter, reason_code="wrong_item", was_prepared=False)
    dish = rig.line(tablet, check, waiter).model_copy(update={"void": off})
    order = rig.order(tablet, waiter, [dish], check=check)
    rig.push(tablet, orders=[order], sent=at(4))
    elsewhere = rig.device(rig.there)
    voids, events = push_store.load_fold_receipts(rig.conn, elsewhere, [order.id])
    rig.conn.rollback()
    assert voids == {} and events == {}
