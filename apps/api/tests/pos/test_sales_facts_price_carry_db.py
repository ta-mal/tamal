"""#465 (TM-457): a cleared sale also flagged `price_changed` (#310) stays cleared while its money
is as the person cleared it, as #317 decided for a merge (ERMO 2026-12-10, "Only if money
changes"; for these flags: proposed, the recommended default).

`price_changed` stays on an order once raised, so its clearance was of more than `merged_into`
and the order was held again on every change, a table move included. The price was already
reviewed: a table move keeps the clearance (with a `pos_sales.hold_carried` audit row), a change
of its money holds it again. `permission_missing`, `sync_conflict` and `identity_unverified` are
untouched (test_sales_facts_merge_rehold_db.py has the merge alone).
"""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig, open_price
from sales_rig import (
    LUPITA,
    admin,
    audited,
    day_sales,
    edited,
    found,
    gap,
    held_seq,
    on,
    paid_order,
)

from mermia_api.pos import sales_approvals, sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 15)
PLATE = 12000  # the menu price, in centavos
OFF = 2000  # rung off the menu


@pytest.fixture
def menu(rig: Rig, db_url: str) -> Iterator[Rig]:
    """The rig's item at 120 pesos at `here` from 2027-01-01, not open price."""
    with psycopg.connect(db_url) as conn:
        conn.execute("set session_replication_role = replica")
        row = conn.execute(
            """insert into public.menu_item_price (tenant_id, location_id, menu_item_id,
                                                   price_gross, effective_from)
               values (%s, %s, %s, %s, %s) returning id""",
            (rig.tenant, rig.here, rig.item, PLATE, dt.date(2027, 1, 1)),
        ).fetchone()
    assert row is not None
    open_price(db_url, rig.item, False)
    rig.sent_on_order_day = True  # #463: priced on the day received too
    try:
        yield rig
    finally:
        rig.sent_on_order_day = False
        with psycopg.connect(db_url) as conn:
            conn.execute("set session_replication_role = replica")
            conn.execute("delete from public.menu_item_price where id = %s", (row[0],))
        open_price(db_url, rig.item, True)


def _clear(rig: Rig, order_id: UUID) -> None:
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order_id, change_seq=held_seq(rig, order_id), user_id=LUPITA
    )
    assert done.code == "cleared"


def _facts(rig: Rig, order_id: UUID) -> tuple[object, ...]:
    """(total, live lines, payments, reconcile reason) of the order's ticket."""
    got = found(rig, order_id)
    live = [x for x in got["lines"] if not x["is_void"]]
    return got["total"], len(live), [y["amount"] for y in got["payments"]], gap(rig, order_id)


def _moved(order: p.Order, at: dt.datetime) -> p.Order:
    return edited(order, table_label="Mesa 9", changed_at=p.OrderChangedAt(table=at), updated_at=at)


def _tip(rig: Rig, order_id: UUID, by: int) -> None:
    admin(
        rig,
        "update public.pos_order set tip = tip + %s where tenant_id = %s and id = %s",
        by,
        rig.tenant,
        order_id,
    )
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=order_id)


def test_a_cleared_merge_also_flagged_price_changed_stays_cleared_after_a_table_move(
    menu: Rig,
) -> None:
    rig = menu
    one, cashier = rig.device(), rig.person("cashier")
    a = paid_order(rig, one, cashier, on(DAY), OFF)
    b = paid_order(rig, one, cashier, on(DAY, 15), PLATE)
    rig.push(one, orders=[a, b])
    assert gap(rig, a.id) == "held: price_changed"
    out = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.merged_out, at=on(DAY, 16), by=cashier, device_id=one
    )
    a = edited(a, merged_into_order_id=b.id, events=[*a.events, out])
    rig.push(one, orders=[a])
    _clear(rig, a.id)  # the row showed the price first: held again as a merge (TM-318)
    assert gap(rig, a.id) == "held: merged_into"
    _clear(rig, a.id)  # the person approves the move: cleared for both flags
    assert _facts(rig, a.id) == (0, 0, [OFF], "merged_away")
    assert day_sales(rig, DAY) == ("ticket", PLATE, 1)  # A's ticket is B's now (#457)

    rig.push(one, orders=[_moved(a, on(DAY, 20))])  # 8 pm: the waiter moves it to another table
    stored = rig.stored(a.id)
    assert stored is not None and stored.table_label == "Mesa 9"
    assert _facts(rig, a.id) == (0, 0, [OFF], "merged_away")  # still cleared, not held
    [(who, kind, _, after)] = audited(rig, "pos_sales.hold_carried", a.id)
    assert (who, kind, after["flags"]) == (None, "system", ["price_changed", "merged_into"])

    _tip(rig, a.id, 3000)  # its money changes: held again
    assert gap(rig, a.id) == "held: price_changed"
    assert _facts(rig, a.id)[:3] == (0, 0, [OFF])  # the facts keep the cleared version


def test_a_cleared_price_change_stays_cleared_after_a_table_move(menu: Rig) -> None:
    rig = menu
    day = DAY + dt.timedelta(days=1)
    one, cashier = rig.device(), rig.person("cashier")
    order = paid_order(rig, one, cashier, on(day), OFF)
    rig.push(one, orders=[order])
    assert gap(rig, order.id) == "held: price_changed"
    _clear(rig, order.id)
    assert _facts(rig, order.id) == (OFF, 1, [OFF], None)

    rig.push(one, orders=[_moved(order, on(day, 20))])
    assert _facts(rig, order.id) == (OFF, 1, [OFF], None)  # still counted, not held
    assert found(rig, order.id)["table_label"] == "Mesa 9"
    assert day_sales(rig, day) == ("ticket", OFF, 1)
    assert len(audited(rig, "pos_sales.hold_carried", order.id)) == 1

    _tip(rig, order.id, 3000)
    assert gap(rig, order.id) == "held: price_changed"
    _tip(rig, order.id, -3000)  # back to what the person cleared: cleared again
    assert _facts(rig, order.id) == (OFF, 1, [OFF], None)


def test_another_option_at_the_same_price_holds_a_cleared_price_change_again(menu: Rig) -> None:
    """The options are part of the money a price clearance reviewed (TM-457 round 1): a line
    replaced by one with another off-catalog option at the same price is held again."""
    rig = menu
    day = DAY + dt.timedelta(days=3)
    one, cashier = rig.device(), rig.person("cashier")
    taken = p.LineModifier(group_id=uuid4(), option_id=uuid4(), name="Extra", price_delta=0)
    order = paid_order(rig, one, cashier, on(day), PLATE)
    order = edited(order, lines=[x.model_copy(update={"modifiers": [taken]}) for x in order.lines])
    rig.push(one, orders=[order])
    assert gap(rig, order.id) == "held: price_changed"  # an option the catalog does not have
    _clear(rig, order.id)
    assert _facts(rig, order.id) == (PLATE, 1, [PLATE], None)

    old = order.lines[0]
    other = taken.model_copy(update={"option_id": uuid4()})
    at = on(day, 20)
    new = old.model_copy(
        update={"id": uuid4(), "modifiers": [other], "replaces_line_id": old.id, "created_at": at}
    )
    rig.push(one, orders=[edited(order, lines=[old, new], updated_at=at)])
    stored = rig.stored(order.id)
    assert stored is not None and stored.totals.total == PLATE  # the same money in every amount
    assert gap(rig, order.id) == "held: price_changed"
    assert audited(rig, "pos_sales.hold_carried", order.id) == []


def test_another_flag_with_a_price_change_is_still_held_again(menu: Rig) -> None:
    """`permission_missing` and the others are untouched: a clearance of them and the price is
    held again on the next change, as before."""
    rig = menu
    day = DAY + dt.timedelta(days=2)
    one, cashier = rig.device(), rig.person("cashier")
    order = paid_order(rig, one, cashier, on(day), OFF)
    rig.prove = False  # no PIN session: also `identity_unverified`
    rig.push(one, orders=[order])
    rig.prove = True
    assert gap(rig, order.id) == "held: identity_unverified"
    _clear(rig, order.id)
    assert gap(rig, order.id) is None

    rig.push(one, orders=[_moved(order, on(day, 20))])
    assert (gap(rig, order.id) or "").startswith("held: ")
    assert audited(rig, "pos_sales.hold_carried", order.id) == []
