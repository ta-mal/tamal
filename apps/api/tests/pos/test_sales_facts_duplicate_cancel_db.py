"""#342: a later duplicate cancel from a second tablet keeps a kept cancellation.

Tablet one, offline, voids A's lines, cancels A and then merges it into B, and pushes once: its
own `cancelled` event comes strictly before its `merged_out` event, so A keeps its cancellation
(TM-339). Tablet two, also offline with A, cancelled it too and pushes later, with a later `at`.
The server stores tablet two's `cancelled` event under tablet two; the order's numbers do not
move (the end and the merge stay in one write). Once the merging tablet's own end comes strictly
before its merge, a later end event from any tablet must not undo that: the cancellation stays,
in exact centavos, in the day's report and the reconcile, through a re-project and a re-push.
Sales are unchanged in every case.
"""

import datetime as dt
from uuid import UUID

import pytest
from merge_rig import cancellations, ended, holds, listed, merged, void
from push_rig import Rig
from sales_rig import day_sales, edited, on, paid_order

from mermia_api.pos import sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 5, 20)
KEPT = (1, 7300, [[2, 7300]])


def _scene(rig: Rig, day: dt.date) -> tuple[UUID, UUID, p.Order, p.Order]:
    """B (31.00, sold and pushed) and open A (28.00 and 45.00) stored by tablet one. Answers the
    two tablets, then A as tablet one pushes it (voided and cancelled at 16:00, merged into B at
    16:05, one push) and A as tablet two pushes it (voided and cancelled at 16:20, no merge)."""
    one, two, manager = rig.device(), rig.device(), rig.person("manager")
    b = paid_order(rig, one, manager, on(day, 15), 3100)  # sells something else
    sold = paid_order(rig, one, manager, on(day), 2800, 4500)
    open_a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    rig.push(one, orders=[b, open_a])

    def cancelled_on(device: UUID, when: dt.datetime) -> p.Order:
        lines = [void(x, manager, when, "cliente_cambio") for x in open_a.lines]
        return ended(edited(open_a, lines=lines), "cancelled", when, by=manager, device=device)

    late = on(day, 16)
    gone = merged(cancelled_on(one, late), b.id, manager, one, late + dt.timedelta(minutes=5))
    return one, two, gone, cancelled_on(two, late + dt.timedelta(minutes=20))


def _kept(rig: Rig, order: p.Order, day: dt.date) -> None:
    """A's cancellation stands: 2 lines, 7300 centavos, in the day's report and the reconcile;
    the day sells only B."""
    assert cancellations(rig, day) == KEPT
    [(reason, detail)] = listed(rig, order.id)
    assert reason == "merged_away"
    assert "2 voided line(s)" in detail and "worth 7300 centavos" in detail
    assert day_sales(rig, day) == ("ticket", 3100, 1)


def _reprojected(rig: Rig, order: p.Order) -> None:
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=order.id)


def test_a_later_duplicate_cancel_from_another_tablet_keeps_the_cancellation(rig: Rig) -> None:
    """The issue's scenario: tablet one cancels then merges in one push; tablet two's cancel of
    the same order arrives later, with a later instant."""
    day = DAY
    one, two, gone, dup = _scene(rig, day)
    assert holds(rig.push(one, orders=[gone])) == [set()]
    _kept(rig, gone, day)

    assert holds(rig.push(two, orders=[dup])) == [set()]
    _kept(rig, gone, day)
    _reprojected(rig, gone)
    _kept(rig, gone, day)


def test_a_duplicate_cancel_that_arrives_first_keeps_the_cancellation(rig: Rig) -> None:
    """Tablet two's cancel reaches the server before tablet one's cancel and merge: the server's
    order already puts the end first."""
    day = DAY + dt.timedelta(days=1)
    one, two, gone, dup = _scene(rig, day)
    assert holds(rig.push(two, orders=[dup])) == [set()]
    assert cancellations(rig, day) == KEPT

    assert holds(rig.push(one, orders=[gone])) == [set()]
    _kept(rig, gone, day)
    _reprojected(rig, gone)
    _kept(rig, gone, day)


def test_a_duplicate_cancel_after_the_merge_on_the_same_tablet_keeps_the_cancellation(
    rig: Rig,
) -> None:
    """Tablet one writes a second `cancelled` event at 16:10, after its 16:05 merge, in the same
    push: its 16:00 cancel still came first on its own clock."""
    day = DAY + dt.timedelta(days=3)
    one, _, gone, _ = _scene(rig, day)
    manager = gone.events[-1].by
    again = ended(gone, "cancelled", on(day, 16) + dt.timedelta(minutes=10), by=manager, device=one)
    again = edited(again, cancelled_at=gone.cancelled_at)
    assert holds(rig.push(one, orders=[again])) == [set()]
    _kept(rig, again, day)
    _reprojected(rig, again)
    _kept(rig, again, day)


def test_re_pushing_both_tablets_changes_nothing(rig: Rig) -> None:
    """Both tablets push their documents again (an outbox retry): nothing is written, the order's
    change sequence does not move, and the cancellation stays, before and after a re-project."""
    day = DAY + dt.timedelta(days=2)
    one, two, gone, dup = _scene(rig, day)
    rig.push(one, orders=[gone])
    rig.push(two, orders=[dup])
    seq = rig.count("select change_seq from public.pos_order where id = %s", gone.id)

    for _ in range(2):
        assert holds(rig.push(one, orders=[gone])) == [set()]
        assert holds(rig.push(two, orders=[dup])) == [set()]
        assert rig.count("select change_seq from public.pos_order where id = %s", gone.id) == seq
        _kept(rig, gone, day)
        _reprojected(rig, gone)
        _kept(rig, gone, day)
