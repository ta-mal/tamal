"""TM-339: "closed or cancelled before the merge" is the server's order, not the device clocks'.

An emptied order merged into another (TM-333) keeps a ticket with its voids only when its close
or cancel reached the server in an earlier write than its merge (`pos_order.ended_seq` before
`merged_seq`, the location's change sequence). A merge that arrived first, or in the same write
as the end, is a merge of an open order: the source has no ticket and no reconcile row, so its
moved lines never count as cancelled while the order they went into sells them. The one
exception in the same write: a closed order that took a payment (since reversed) keeps its
voids, since a paid ticket's voids are never a sale or a cancellation (#337 makes it count as no
ticket). No `at` of an event, `closed_at` or `cancelled_at` is read.
"""

import datetime as dt
from uuid import UUID

import pytest
from merge_rig import cancellations, ended, holds, listed, merged, void, voids
from push_rig import Rig
from sales_rig import day_sales, edited, found, gap, on, paid_order, ticket

from mermia_api.pos import sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 6, 1)
ENDS = ["closed", "cancelled"]


def _tables(rig: Rig, day: dt.date, device: UUID, by: UUID) -> tuple[p.Order, p.Order]:
    """Open table A (28.00 and 45.00, sent to the kitchen) stored on the server, and table B,
    which will sell A's two lines once they are joined (closed and paid, not pushed yet)."""
    sold = paid_order(rig, device, by, on(day), 2800, 4500)
    a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    rig.push(device, orders=[a])
    b = paid_order(rig, device, by, on(day, 15), 2800, 4500)
    return a, b


def _joined(
    a: p.Order, b: p.Order, by: UUID, device: UUID, when: dt.datetime, *, event: bool = True
) -> p.Order:
    """The normal merge: A's lines are voided on A (`unida`) and rung again on B."""
    lines = [void(x, by, when, "unida") for x in a.lines]
    return merged(a, b.id, by, device, when, event=event, lines=lines)


def _nothing_for_a(rig: Rig, a: p.Order, day: dt.date) -> None:
    """A has no ticket and no reconcile row; B's two lines count once, and no cancellation."""
    assert (ticket(rig, a.id), listed(rig, a.id)) == (None, [])
    assert day_sales(rig, day) == ("ticket", 7300, 1)
    assert cancellations(rig, day) == (0, 0, [])


@pytest.mark.parametrize("end", ENDS)
def test_a_merge_and_an_end_at_the_same_instant_give_the_source_nothing(rig: Rig, end: str) -> None:
    """One tap joins the tables and ends A: the merge and the end carry the same instant."""
    day = DAY + dt.timedelta(days=ENDS.index(end))
    tablet, manager = rig.device(), rig.person("manager")
    a, b = _tables(rig, day, tablet, manager)
    when = on(day, 15) + dt.timedelta(minutes=5)
    joined = ended(_joined(a, b, manager, tablet, when), end, when)
    assert holds(rig.push(tablet, orders=[b, joined])) == [set(), set()]

    _nothing_for_a(rig, a, day)


@pytest.mark.parametrize("end", ENDS)
def test_a_slow_tablet_that_ends_the_merged_order_gives_it_nothing(rig: Rig, end: str) -> None:
    """Tablet one joins the open tables; tablet two, whose clock is 10 minutes behind, then ends
    the emptied A. By the clocks A ended before the merge; the server got the merge first."""
    day = DAY + dt.timedelta(days=2 + ENDS.index(end))
    one, two, manager = rig.device(), rig.device(), rig.person("manager")
    a, b = _tables(rig, day, one, manager)
    when = on(day, 15) + dt.timedelta(minutes=5)
    joined = _joined(a, b, manager, one, when)
    assert holds(rig.push(one, orders=[b, joined])) == [set(), set()]
    _nothing_for_a(rig, a, day)

    slow = when - dt.timedelta(minutes=10)
    assert holds(rig.push(two, orders=[ended(joined, end, slow)])) == [set()]

    _nothing_for_a(rig, a, day)
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    _nothing_for_a(rig, a, day)


@pytest.mark.parametrize("end", ENDS)
def test_a_merge_with_no_merged_out_event_gives_the_ended_source_nothing(
    rig: Rig, end: str
) -> None:
    """The app sets `merged_into_order_id` but writes no `merged_out` event: in one push with
    the end, and in two (the end later, by another tablet)."""
    day = DAY + dt.timedelta(days=4 + ENDS.index(end))
    one, two, manager = rig.device(), rig.device(), rig.person("manager")
    a, b = _tables(rig, day, one, manager)
    when = on(day, 15) + dt.timedelta(minutes=5)
    joined = _joined(a, b, manager, one, when, event=False)
    later = when + dt.timedelta(minutes=1)
    assert holds(rig.push(one, orders=[b, ended(joined, end, later)])) == [set(), set()]
    _nothing_for_a(rig, a, day)

    day2 = day + dt.timedelta(days=10)
    a2, b2 = _tables(rig, day2, one, manager)
    when2 = on(day2, 15) + dt.timedelta(minutes=5)
    joined2 = _joined(a2, b2, manager, one, when2, event=False)
    assert holds(rig.push(one, orders=[b2, joined2])) == [set(), set()]
    rig.push(two, orders=[ended(joined2, end, when2 - dt.timedelta(hours=1))])
    _nothing_for_a(rig, a2, day2)


def test_a_normal_merge_of_an_open_order_keeps_no_ticket(rig: Rig) -> None:
    """Join the open tables, then close the emptied A later on the same tablet: no ticket, no
    reconcile row, and a re-project changes nothing."""
    day = DAY + dt.timedelta(days=6)
    tablet, manager = rig.device(), rig.person("manager")
    a, b = _tables(rig, day, tablet, manager)
    when = on(day, 15) + dt.timedelta(minutes=5)
    joined = _joined(a, b, manager, tablet, when)
    rig.push(tablet, orders=[b, joined])
    rig.push(tablet, orders=[ended(joined, "closed", when + dt.timedelta(minutes=1))])

    _nothing_for_a(rig, a, day)
    assert sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id).held == {}
    _nothing_for_a(rig, a, day)


def test_a_real_cancel_then_a_merge_from_a_slow_tablet_keeps_the_cancellation(rig: Rig) -> None:
    """A is cancelled (both lines voided `cliente_cambio`) and pushed. Later a tablet whose clock
    is two hours behind merges the cancelled A into B. By the clocks the merge came first; the
    server got the cancel first, so the cancellation and its voids stay."""
    day = DAY + dt.timedelta(days=7)
    one, two, manager = rig.device(), rig.device(), rig.person("manager")
    b = paid_order(rig, one, manager, on(day, 15), 3100)  # sells something else
    sold = paid_order(rig, one, manager, on(day), 2800, 4500)
    open_a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    late = on(day, 16)
    cancelled = ended(
        edited(open_a, lines=[void(x, manager, late, "cliente_cambio") for x in open_a.lines]),
        "cancelled",
        late,
    )
    rig.push(one, orders=[b, cancelled])
    before = cancellations(rig, day)
    assert before == (1, 7300, [[2, 7300]])

    slow = late - dt.timedelta(hours=1)  # really 17:00 on tablet two, which says 15:00
    assert holds(rig.push(two, orders=[merged(cancelled, b.id, manager, two, slow)])) == [set()]

    got = found(rig, cancelled.id)
    assert (got["status"], got["total"], got["payments"]) == ("cancelled", 7300, [])
    assert [v[2] for v in voids(got)] == ["cliente_cambio", "cliente_cambio"]
    assert cancellations(rig, day) == before
    assert day_sales(rig, day) == ("ticket", 3100, 1)
    assert gap(rig, cancelled.id) == "merged_away"
