"""TM-318 (#318): clearing a merged-away order whose lines the merge did not void.

Once a manager clears it, its lines count once, in the order it went into, when that order is
stored at the same location (`app.pos_sales_merge_target`); test_sales_facts_merge_db.py has the
two-tablet case. Here the edges: the target stored only after the clearance, an order that took no
payment, a cancelled one, and a target at another location (round 3 R3-1).
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import LUPITA, day_sales, edited, found, gap, held_seq, on, paid_order

from mermia_api.pos import sales_approvals, sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 4, 20)


def _merged(order: p.Order, into: UUID, device: UUID, by: UUID) -> p.Order:
    """`order` merged into `into` by `device`, its lines left as they were (not voided)."""
    when = order.opened_at + dt.timedelta(minutes=40)
    event = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.merged_out, at=when, by=by, device_id=device
    )
    return edited(order, merged_into_order_id=into, events=[*order.events, event])


def _clear(rig: Rig, order_id: UUID) -> None:
    seq = held_seq(rig, order_id)
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order_id, change_seq=seq, user_id=LUPITA
    )
    assert done.code == "cleared"


def test_a_target_stored_after_the_clear_moves_the_lines_on_the_next_re_project(rig: Rig) -> None:
    one, two = rig.device(), rig.device()
    cashier = rig.person("cashier")
    a = paid_order(rig, two, cashier, on(DAY), 2800, 4500)
    rig.push(two, orders=[a])
    b = paid_order(rig, one, cashier, on(DAY, 15), 2800, 4500)  # A's lines, rung on B
    rig.push(one, orders=[_merged(a, b.id, one, cashier)])  # the merge, before B reaches the server
    assert gap(rig, a.id) == "held: merged_into"

    _clear(rig, a.id)  # B is not stored: A keeps its lines (nothing else counts them yet)
    assert found(rig, a.id)["total"] == 7300
    assert gap(rig, a.id) is None
    assert day_sales(rig, DAY) == ("ticket", 7300, 1)

    rig.push(one, orders=[b])  # B arrives: the lines count twice until A is re-projected
    assert day_sales(rig, DAY) == ("ticket", 14600, 2)
    assert gap(rig, a.id) == "stale"  # the reconcile shows it, and the hourly job heals stale rows

    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    got = found(rig, a.id)
    assert (got["total"], [y["amount"] for y in got["payments"]]) == (0, [7300])
    assert gap(rig, a.id) == "payments_differ"
    assert day_sales(rig, DAY) == ("ticket", 7300, 2)


def test_a_cleared_merge_that_took_no_payment_counts_no_ticket_and_stays_listed(rig: Rig) -> None:
    day = DAY + dt.timedelta(days=1)
    one = rig.device()
    cashier = rig.person("cashier")
    a = edited(paid_order(rig, one, cashier, on(day), 2800, 4500), payments=[])  # closed, owing
    b = paid_order(rig, one, cashier, on(day, 15), 2800, 4500)
    rig.push(one, orders=[b, _merged(a, b.id, one, cashier)])
    assert (gap(rig, a.id) or "").startswith("held: ")

    _clear(rig, a.id)
    got = found(rig, a.id)
    assert (got["status"], got["total"], got["payments"], got["voids_only"]) == (
        "paid",
        0,
        [],
        True,
    )
    assert gap(rig, a.id) == "merged_away"  # never silently gone: a person acknowledges it
    assert day_sales(rig, day) == ("ticket", 7300, 1)  # B alone, one ticket


def test_a_cleared_cancelled_merge_keeps_its_whole_cancellation(rig: Rig) -> None:
    day = DAY + dt.timedelta(days=2)
    one = rig.device()
    cashier = rig.person("cashier")
    closed = paid_order(rig, one, cashier, on(day), 2800, 4500)
    a = edited(
        closed,
        payments=[],
        status=p.OrderStatus.cancelled,
        closed_at=None,
        cancelled_at=closed.closed_at,
    )
    b = paid_order(rig, one, cashier, on(day, 15), 2800, 4500)
    rig.push(one, orders=[b, _merged(a, b.id, one, cashier)])
    assert (gap(rig, a.id) or "").startswith("held: ")

    _clear(rig, a.id)
    got = found(rig, a.id)
    assert (got["status"], got["total"]) == ("cancelled", 7300)  # a cancellation is no sale
    assert len([x for x in got["lines"] if not x["is_void"]]) == 2
    assert day_sales(rig, day) == ("ticket", 7300, 1)  # B's sale, once


def test_clearing_a_merge_into_another_locations_order_keeps_the_sale(rig: Rig) -> None:
    """The order it names exists, but at another location: it holds none of these lines, so the
    sale stays (round 3 R3-1)."""
    day = DAY + dt.timedelta(days=3)
    here, elsewhere = rig.device(), rig.device(rig.there)
    cashier = rig.person("cashier")
    order = paid_order(rig, here, cashier, on(day), 2800, 4500)
    rig.push(here, orders=[order])
    other = edited(paid_order(rig, elsewhere, cashier, on(day), 2800, 4500), location_id=rig.there)
    rig.push(elsewhere, orders=[other])
    assert rig.stored(other.id) is not None

    rig.push(here, orders=[_merged(order, other.id, here, cashier)])
    assert gap(rig, order.id) == "held: merged_into"
    _clear(rig, order.id)
    got = found(rig, order.id)
    assert (got["status"], got["total"]) == ("paid", 7300)  # its lines still count here
    assert gap(rig, order.id) is None
    assert day_sales(rig, day) == ("ticket", 7300, 1)
