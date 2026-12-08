"""TM-339: "closed or cancelled before the merge" is the server's order, not the device clocks'.

An emptied order merged into another (TM-333) keeps a ticket with its voids only when its close
or cancel reached the server in an earlier write than its merge (`pos_order.ended_seq` before
`merged_seq`, the location's change sequence). A merge that arrived first is a merge of an open
order: the source has no ticket and no reconcile row, so its moved lines never count as cancelled
while the order they went into sells them. When both arrive in the same write (one push), the
order is the one tablet's own: the source keeps its facts only when its latest `closed` or
`cancelled` event and its first `merged_out` event come from the same device and the end is
strictly earlier on that device's clock. Equal instants, two devices or a missing event give the
merge of an open order. Also in the same write, a closed order that took a payment (since
reversed) keeps its voids, since a paid ticket's voids are never a sale or a cancellation (#337
makes it count as no ticket). `closed_at`, `cancelled_at` and different devices' clocks are never
compared.
"""

import datetime as dt
from uuid import UUID

import pytest
from merge_rig import backfilled, cancellations, ended, holds, listed, merged, void, voids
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
    """One tap joins the tables and ends A: the merge and the end carry the same instant, with
    both events from the same tablet (strictly earlier is required)."""
    day = DAY + dt.timedelta(days=ENDS.index(end))
    tablet, manager = rig.device(), rig.person("manager")
    a, b = _tables(rig, day, tablet, manager)
    when = on(day, 15) + dt.timedelta(minutes=5)
    joined = ended(_joined(a, b, manager, tablet, when), end, when, by=manager, device=tablet)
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


def test_one_tablet_cancels_then_merges_in_one_push_and_keeps_the_cancellation(rig: Rig) -> None:
    """Offline, one tablet voids A's lines and cancels A at 16:00, then merges it into B at 16:05,
    and pushes once: its own clock puts the cancel first, so the cancellation stays, in exact
    centavos, in the day's report and the reconcile, and a re-project keeps it."""
    day = DAY + dt.timedelta(days=20)
    tablet, manager = rig.device(), rig.person("manager")
    b = paid_order(rig, tablet, manager, on(day, 15), 3100)  # sells something else
    sold = paid_order(rig, tablet, manager, on(day), 2800, 4500)
    open_a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    rig.push(tablet, orders=[b, open_a])
    late = on(day, 16)
    voided = edited(open_a, lines=[void(x, manager, late, "cliente_cambio") for x in open_a.lines])
    cancelled = ended(voided, "cancelled", late, by=manager, device=tablet)
    gone = merged(cancelled, b.id, manager, tablet, late + dt.timedelta(minutes=5))
    assert holds(rig.push(tablet, orders=[gone])) == [set()]

    for _ in range(2):  # as pushed, then re-projected
        assert cancellations(rig, day) == (1, 7300, [[2, 7300]])
        assert day_sales(rig, day) == ("ticket", 3100, 1)
        [(reason, detail)] = listed(rig, gone.id)
        assert reason == "merged_away"
        assert "2 voided line(s)" in detail and "worth 7300 centavos" in detail
        sales_reproject.reproject(rig.conn, rig.tenant, order_id=gone.id)


def _one_push(rig: Rig, day: dt.date, end: str, gap_minutes: int, *, event: bool) -> p.Order:
    """Open A stored; then, in one push by one tablet, A is ended `gap_minutes` after the merge
    (negative: before it), with its end event when `event`, and joined into B. Answers A."""
    tablet, manager = rig.device(), rig.person("manager")
    a, b = _tables(rig, day, tablet, manager)
    when = on(day, 15) + dt.timedelta(minutes=5)
    at = when + dt.timedelta(minutes=gap_minutes)
    joined = _joined(a, b, manager, tablet, when)
    done = ended(joined, end, at, by=manager if event else None, device=tablet)
    assert holds(rig.push(tablet, orders=[b, done])) == [set(), set()]
    return done


@pytest.mark.parametrize("end", ENDS)
def test_one_tablet_merges_an_open_order_then_ends_it_in_one_push(rig: Rig, end: str) -> None:
    """The normal merge, then the emptied A ended a minute later on the same tablet: no ticket."""
    day = DAY + dt.timedelta(days=21 + ENDS.index(end))
    a = _one_push(rig, day, end, 1, event=True)
    _nothing_for_a(rig, a, day)


@pytest.mark.parametrize("end", ENDS)
def test_an_end_with_no_end_event_in_the_same_push_gives_nothing(rig: Rig, end: str) -> None:
    """`closed_at` or `cancelled_at` a minute before the merge, but no `closed` or `cancelled`
    event: the device's order is unknown, so it is the merge of an open order."""
    day = DAY + dt.timedelta(days=23 + ENDS.index(end))
    a = _one_push(rig, day, end, -1, event=False)
    _nothing_for_a(rig, a, day)


@pytest.mark.parametrize("canceller", ["same tablet", "another tablet"])
def test_equal_numbers_compare_only_one_tablets_events(rig: Rig, canceller: str) -> None:
    """The server stores each event under the tablet that pushed it, so two tablets' events meet
    under equal numbers only in an order stored before TM-339 (its backfill gives both numbers the
    order's `change_seq`). A cancel then a merge, in two pushes: re-projected after the backfill,
    one tablet's events keep the cancellation; another tablet's cancel is never compared with the
    merging tablet's clock, so A has nothing, as if one push brought both."""
    day = DAY + dt.timedelta(days=25 + ["same tablet", "another tablet"].index(canceller))
    one, manager = rig.device(), rig.person("manager")
    two = one if canceller == "same tablet" else rig.device()
    b = paid_order(rig, one, manager, on(day, 15), 3100)
    sold = paid_order(rig, one, manager, on(day), 2800, 4500)
    open_a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    late = on(day, 16)
    voided = edited(open_a, lines=[void(x, manager, late, "cliente_cambio") for x in open_a.lines])
    cancelled = ended(voided, "cancelled", late, by=manager, device=two)
    rig.push(one, orders=[b])
    rig.push(two, orders=[cancelled])
    gone = merged(cancelled, b.id, manager, one, late + dt.timedelta(minutes=5))
    rig.push(one, orders=[gone])
    assert cancellations(rig, day) == (1, 7300, [[2, 7300]])  # two pushes: the server's order

    backfilled(rig, gone.id)
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=gone.id)

    if canceller == "same tablet":
        assert cancellations(rig, day) == (1, 7300, [[2, 7300]])
        assert gap(rig, gone.id) == "merged_away"
    else:
        assert cancellations(rig, day) == (0, 0, [])
        assert (ticket(rig, gone.id), listed(rig, gone.id)) == (None, [])
    assert day_sales(rig, day) == ("ticket", 3100, 1)
