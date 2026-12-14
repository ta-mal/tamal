"""TM-318 (#318): clearing a merged-away order whose lines the merge did not void.

Once a manager clears it from a `held: merged_into` row, its lines count once, in the order the
row named when that order's sale counts at the same location (`app.pos_sales_merge_target`,
recorded with the clearance); test_sales_facts_merge_db.py has the two-tablet case. Here the
edges: the target stored after the clearance or no longer counted, a row that showed another flag
first, a cancelled order, targets that do not count (a chain, a loop, a held one) and a target at
another location (round 3 R3-1). Lines never move without a person's clearance.
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from merge_rig import listed
from merge_rig import reopened as _reopened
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


def _moved(rig: Rig, order_id: UUID) -> tuple[object, ...]:
    """(total, live lines, payments, reconcile reason) of a cleared order's ticket."""
    got = found(rig, order_id)
    live = [x for x in got["lines"] if not x["is_void"]]
    return got["total"], len(live), [y["amount"] for y in got["payments"]], gap(rig, order_id)


def test_a_target_stored_after_the_clear_is_held_again_for_a_person(rig: Rig) -> None:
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

    rig.push(one, orders=[b])  # B arrives: the lines count twice, held for a person at once
    assert day_sales(rig, DAY) == ("ticket", 14600, 2)
    assert gap(rig, a.id) == "held: merged_into"  # in B's push, not an hour later (#457)

    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)  # no move without a person
    assert _moved(rig, a.id) == (7300, 2, [7300], "held: merged_into")

    _clear(rig, a.id)  # the person approves the move
    assert _moved(rig, a.id) == (0, 0, [7300], "merged_away")
    assert day_sales(rig, DAY) == ("ticket", 7300, 1)
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)  # and a re-project keeps it
    assert _moved(rig, a.id) == (0, 0, [7300], "merged_away")

    seen = sales_approvals.acknowledge(
        rig.conn, rig.tenant, a.id, change_seq=held_seq(rig, a.id), user_id=LUPITA
    )
    assert seen.code == "acknowledged"
    assert gap(rig, a.id) is None  # marked as seen: off the list, the figures unchanged
    assert day_sales(rig, DAY) == ("ticket", 7300, 1)


def test_a_row_that_showed_another_flag_first_is_held_again_as_a_merge(rig: Rig) -> None:
    """Closed owing, A is `held: sync_conflict` first: the person never saw the merge, so the
    first clearance moves nothing and holds it as `held: merged_into`; the second moves it. With
    no payment, its ticket then counts as no ticket and stays listed."""
    day = DAY + dt.timedelta(days=1)
    one = rig.device()
    cashier = rig.person("cashier")
    a = edited(paid_order(rig, one, cashier, on(day), 2800, 4500), payments=[])  # closed, owing
    b = paid_order(rig, one, cashier, on(day, 15), 2800, 4500)
    rig.push(one, orders=[b, _merged(a, b.id, one, cashier)])
    assert gap(rig, a.id) == "held: sync_conflict"

    _clear(rig, a.id)
    assert gap(rig, a.id) == "held: merged_into"
    assert day_sales(rig, day) == ("ticket", 7300, 1)  # A never had facts: B alone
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


def test_a_target_that_does_not_count_keeps_the_lines(rig: Rig) -> None:
    """The lines move only to an order whose sale counts: through a chain (A into B into C) to
    its end, C (#457); not around a loop, not to one held with no ticket (closed owing)."""
    day = DAY + dt.timedelta(days=4)
    one = rig.device()
    cashier = rig.person("cashier")
    c = paid_order(rig, one, cashier, on(day, 16), 2800, 4500)
    b = paid_order(rig, one, cashier, on(day, 15), 1000)
    a = paid_order(rig, one, cashier, on(day), 2800, 4500)
    rig.push(one, orders=[c, b, a])
    rig.push(one, orders=[_merged(b, c.id, one, cashier), _merged(a, b.id, one, cashier)])
    seq = held_seq(rig, a.id)
    unseen = sales_approvals.clear_hold(rig.conn, rig.tenant, a.id, change_seq=seq, user_id=LUPITA)
    # an app that showed only B may not send the lines to C: it must update (#472)
    assert unseen.code == "update_app"
    assert gap(rig, a.id) == "held: merged_into"
    seen = sales_approvals.clear_hold(
        rig.conn,
        rig.tenant,
        a.id,
        change_seq=seq,
        user_id=LUPITA,
        lines_go_to=c.id,
        check_lines=True,
    )
    assert seen.code == "cleared"
    assert _moved(rig, a.id) == (0, 0, [7300], "merged_away")  # its lines count in C
    [(_, detail)] = listed(rig, a.id)
    assert str(c.id) in detail

    # C stops counting: A is held again in C's push, as for a direct merge (#457 item 1)
    stored_c = rig.stored(c.id)
    assert stored_c is not None
    manager = rig.person("manager")
    reopen_c = _reopened(stored_c, manager, one, on(day, 19), status=p.OrderStatus.open)
    rig.push(one, orders=[reopen_c])
    assert gap(rig, a.id) == "held: merged_into"

    x = paid_order(rig, one, cashier, on(day, 17), 500)  # X into Y and Y into X
    y = paid_order(rig, one, cashier, on(day, 18), 600)
    rig.push(one, orders=[x, y])
    rig.push(one, orders=[_merged(x, y.id, one, cashier), _merged(y, x.id, one, cashier)])
    _clear(rig, x.id)
    assert _moved(rig, x.id) == (500, 1, [500], None)

    owing = edited(paid_order(rig, one, cashier, on(day, 19), 700), payments=[])
    rig.push(one, orders=[owing])  # held, never counted: no ticket
    z = paid_order(rig, one, cashier, on(day, 20), 800)
    rig.push(one, orders=[z])
    rig.push(one, orders=[_merged(z, owing.id, one, cashier)])
    _clear(rig, z.id)
    assert _moved(rig, z.id) == (800, 1, [800], None)


def test_a_target_that_stops_counting_holds_the_order_again(rig: Rig) -> None:
    """A's lines moved to B; B is reopened: a person decides again, and the lines come back."""
    day = DAY + dt.timedelta(days=5)
    one = rig.device()
    cashier = rig.person("cashier")
    a = paid_order(rig, one, cashier, on(day), 2800, 4500)
    b = paid_order(rig, one, cashier, on(day, 15), 2800, 4500)
    rig.push(one, orders=[a, b])
    rig.push(one, orders=[_merged(a, b.id, one, cashier)])
    _clear(rig, a.id)
    assert _moved(rig, a.id) == (0, 0, [7300], "merged_away")

    manager = rig.person("manager")
    # open, or held: not counted
    reopened = _reopened(b, manager, one, on(day, 19), status=p.OrderStatus.open)
    rig.push(one, orders=[reopened])
    assert gap(rig, a.id) == "held: merged_into"  # in B's push (#457)
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    assert _moved(rig, a.id) == (0, 0, [7300], "held: merged_into")  # nothing moves on its own
    _clear(rig, a.id)
    assert _moved(rig, a.id) == (7300, 2, [7300], None)  # the lines count in A again
