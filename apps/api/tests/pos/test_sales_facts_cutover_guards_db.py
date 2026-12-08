"""TM-291 round 4: what guards a change of a location's cut-over date (its Tamal start).

- Security N4: a move that would hand a held order's days back to SR is refused (`held_orders`),
  so moving the date forward and back can never delete a held order's paid ticket.
- Security N8: the audit row of a change says how many POS tickets and how much it removed.
- Security N6 / skeptic N5: the re-project ends at the location's business tomorrow, and a change
  whose re-project would read more than `MAX_REPROJECT_ORDERS` orders is refused.
- Security N5 / skeptic N3: an SR batch that becomes applied waits for the location's sync lock,
  which a date change holds, so neither misses the other.
"""

import datetime as dt
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from push_rig import Rig
from sales_rig import OWNER, audited, edited, found, gap, held_seq, on, paid_order, ticket

from mermia_api.pos import sales_approvals
from tamal_contracts import pos as p

pytestmark = pytest.mark.db

DAY = dt.date(2027, 3, 1)


@pytest.fixture(autouse=True)
def proven(conn: psycopg.Connection[Any], rig: Rig) -> None:
    """Days up to mid-2027 are inside the window, every push carries its PIN sessions, and the
    location starts with no cut-over date."""
    conn.execute("set app.today = '2027-06-30'")
    conn.commit()
    rig.prove = True


def _cancelled_after_payment(rig: Rig, day: dt.date) -> p.Order:
    """A paid order of `day`, then cancelled by a waiter without `pos.void`: held, its paid
    ticket kept."""
    tablet = rig.device()
    cashier, waiter = rig.person("cashier"), rig.person("waiter")
    order = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    rig.push(tablet, orders=[order])
    event = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.cancelled, at=on(day, 20), by=waiter, device_id=tablet
    )
    rig.push(
        tablet,
        orders=[
            edited(
                order,
                status=p.OrderStatus.cancelled,
                cancelled_at=on(day, 20),
                events=[*order.events, event],
            )
        ],
    )
    assert gap(rig, order.id) == "held: permission_missing"
    assert found(rig, order.id)["status"] == "paid"
    return order


def test_a_move_that_hands_a_held_order_back_to_sr_is_refused(rig: Rig) -> None:
    set_cutover = sales_approvals.set_cutover
    assert set_cutover(rig.conn, rig.tenant, rig.here, DAY, user_id=OWNER).code == "set"
    order = _cancelled_after_payment(rig, DAY)

    for day in (DAY + dt.timedelta(days=1), None):  # later, or removed: DAY would go to SR
        refused = set_cutover(rig.conn, rig.tenant, rig.here, day, user_id=OWNER)
        assert (refused.code, refused.reprojection) == ("held_orders", None)
        assert found(rig, order.id)["status"] == "paid"
    refusals = audited(rig, "pos_sales.cutover_refused", rig.here)
    assert [(now["reason"], now["held_orders"]) for _, _, _, now in refusals] == [
        ("held_orders", 1),
        ("held_orders", 1),
    ]

    # earlier is fine: DAY stays Tamal's, the held ticket stays
    earlier = set_cutover(rig.conn, rig.tenant, rig.here, DAY - dt.timedelta(days=1), user_id=OWNER)
    assert earlier.code == "set"
    assert found(rig, order.id)["status"] == "paid"
    assert gap(rig, order.id) == "held: permission_missing"

    # once the hold is cleared, the move goes through, and its audit row says what it removed
    seq = held_seq(rig, order.id)
    cleared = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order.id, change_seq=seq, user_id=OWNER
    )
    assert cleared.code == "cleared"
    assert gap(rig, order.id) is None
    tablet = rig.device()
    other = paid_order(rig, tablet, rig.person("cashier"), on(DAY), 1500)
    rig.push(tablet, orders=[other])
    later = set_cutover(rig.conn, rig.tenant, rig.here, DAY + dt.timedelta(days=1), user_id=OWNER)
    assert later.code == "set"
    assert (ticket(rig, order.id), ticket(rig, other.id)) == (None, None)
    _, _, _, now = audited(rig, "pos_sales.cutover_set", rig.here)[-1]
    assert (now["tickets_removed"], now["total_removed"]) == (2, 7300 + 1500)


def test_a_date_change_re_projects_a_bounded_range(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    today = dt.date(2027, 6, 30)
    orders = [
        paid_order(rig, tablet, cashier, on(day), 2800)
        for day in (today - dt.timedelta(days=1), today, today + dt.timedelta(days=3))
    ]
    rig.push(tablet, orders=orders)
    start = today - dt.timedelta(days=1)

    monkeypatch.setattr(sales_approvals, "MAX_REPROJECT_ORDERS", 1)
    refused = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, start, user_id=OWNER)
    assert (refused.code, refused.reprojection) == ("too_many_orders", None)
    assert [ticket(rig, x.id) for x in orders] == [None, None, None]
    _, _, _, now = audited(rig, "pos_sales.cutover_refused", rig.here)[-1]
    assert (now["reason"], now["orders"]) == ("too_many_orders", 2)

    # the re-project ends at the business tomorrow: the order dated 3 days ahead is not read
    monkeypatch.setattr(sales_approvals, "MAX_REPROJECT_ORDERS", 2)
    done = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, start, user_id=OWNER)
    assert done.code == "set" and done.reprojection is not None
    assert done.reprojection.orders == 2
    assert [found(rig, x.id)["total"] for x in orders[:2]] == [2800, 2800]


def test_an_sr_apply_waits_for_a_date_change_of_its_location(rig: Rig, db_url: str) -> None:
    """Two connections: A sets the date and has not committed; B applies an SR batch of days
    from that date on. B waits on A's lock (here: its lock limit runs out) instead of reading no
    date and applying SR on Tamal's days."""
    with psycopg.connect(db_url) as a, psycopg.connect(db_url) as b:
        a.execute("set role service_role")
        a.execute("set app.today = '2027-06-30'")
        answer = a.execute(
            "select app.pos_sales_set_cutover(%s, %s, %s, %s, 2000)",
            (rig.tenant, rig.here, DAY, OWNER),
        ).fetchone()
        assert answer is not None and answer[0]["code"] == "set"

        b.execute("set lock_timeout = '1s'")
        sr = b.execute(
            """select source_id, parser, split_part(slice_key, ':', 1) || ':'
                      || split_part(slice_key, ':', 2) from public.import_batch
               where tenant_id = %s and location_id = %s and status = 'applied'
                 and parser <> 'tamal_pos@v1'
                 and slice_key ~ ':\\d{4}-\\d{2}-\\d{2}:\\d{4}-\\d{2}-\\d{2}$'
               order by id limit 1""",
            (rig.tenant, rig.here),
        ).fetchone()
        assert sr is not None, "the seed has an applied SR sales batch at the location"
        with pytest.raises(psycopg.errors.LockNotAvailable):
            b.execute(
                """insert into public.import_batch
                     (tenant_id, source_id, location_id, parser, slice_key, status, applied_at)
                   values (%s, %s, %s, %s, %s, 'applied', now())""",
                (rig.tenant, sr[0], rig.here, sr[1], f"{sr[2]}:{DAY}:{DAY}"),
            )
        b.rollback()
        a.rollback()
