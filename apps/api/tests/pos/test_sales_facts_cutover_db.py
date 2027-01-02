"""TM-291 round 3 (ERMO, 2026-12-07, decision 2): SR and POS meet at a cut-over date per location.

Before a location's cut-over date (its Tamal start date) its SR data counts: POS facts for those
days are never projected, and the reconcile lists the orders as `before cut-over`. From the date
on, POS counts and an SR import for those days is refused. A location with no cut-over date
projects no POS facts at all, and SR works as it always has. Setting, moving or removing the date
is an owner's, admin's or manager's approval (`sales_approvals.set_cutover`, audit-logged), and it
re-projects the days it moves.
"""

import datetime as dt
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from push_rig import Rig
from sales_rig import (
    IVAN,
    LUPITA,
    MX,
    OWNER,
    audited,
    day_sales,
    found,
    gap,
    on,
    paid_order,
    ticket,
)

from mermia_api.pos import sales_approvals

pytestmark = pytest.mark.db

SR_DAY = dt.date(2026, 10, 11)
"""The seed's last SR day at Centro (the rig's `here`): aggregate rows, no tickets."""
EARLY = dt.datetime(2026, 8, 1, 12, 0, tzinfo=MX)
"""A pairing before the seed's SR days, so their days are inside the location's window."""


@pytest.fixture(autouse=True)
def proven(conn: psycopg.Connection[Any], rig: Rig) -> None:
    """Days up to mid-2027 are inside the window, every push carries its PIN sessions, and the
    location starts with no cut-over date."""
    conn.execute("set app.today = '2027-06-30'")
    conn.commit()
    rig.prove = True


def test_without_a_cut_over_date_no_pos_sale_counts_and_sr_keeps_its_day(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    tablet = rig.device(paired_at=EARLY)
    cashier = rig.person("cashier")
    sr = day_sales(rig, SR_DAY)
    assert sr is not None and sr[0] == "aggregate"
    order = paid_order(rig, tablet, cashier, on(SR_DAY), 2800)
    later = paid_order(rig, tablet, cashier, on(dt.date(2027, 1, 5)), 4500)

    answer = rig.push(tablet, orders=[order, later])

    assert [r.outcome.value for r in answer.results] == ["applied", "applied"]
    assert (ticket(rig, order.id), ticket(rig, later.id)) == (None, None)
    assert (gap(rig, order.id), gap(rig, later.id)) == ("before cut-over", "before cut-over")
    assert day_sales(rig, SR_DAY) == sr
    # the pilot's normal state: no warning for every sale
    assert not [
        r for r in caplog.records if r.levelname == "WARNING" and "sales facts" in r.getMessage()
    ]


def test_an_sr_aggregate_day_stays_intact_after_a_pos_push_for_that_day(rig: Rig) -> None:
    tablet = rig.device(paired_at=EARLY)
    cashier = rig.person("cashier")
    sr = day_sales(rig, SR_DAY)
    start = SR_DAY + dt.timedelta(days=1)
    done = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, start, user_id=OWNER)
    assert done.code == "set"

    on_sr_day = paid_order(rig, tablet, cashier, on(SR_DAY), 2800)
    on_start = paid_order(rig, tablet, cashier, on(start), 4500)
    rig.push(tablet, orders=[on_sr_day, on_start])

    assert day_sales(rig, SR_DAY) == sr  # the SR aggregates of the day, untouched
    assert ticket(rig, on_sr_day.id) is None
    assert gap(rig, on_sr_day.id) == "before cut-over"
    assert found(rig, on_start.id)["total"] == 4500  # from the cut-over date on, POS counts
    assert gap(rig, on_start.id) is None
    assert day_sales(rig, start) == ("ticket", 4500, 1)


def test_setting_moving_and_removing_the_cut_over_date_re_projects_its_days(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    first, second = dt.date(2027, 1, 9), dt.date(2027, 1, 10)
    a = paid_order(rig, tablet, cashier, on(first), 2800)
    b = paid_order(rig, tablet, cashier, on(second), 4500)
    rig.push(tablet, orders=[a])  # each on its own day (TM-2153)
    rig.push(tablet, orders=[b])
    assert (gap(rig, a.id), gap(rig, b.id)) == ("before cut-over", "before cut-over")

    # only an owner, admin or manager of the location; never over days SR already holds
    refused = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, second, user_id=IVAN)
    assert (refused.code, refused.reprojection) == ("forbidden", None)
    nobody = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, second, user_id=uuid4())
    assert nobody.code == "not_found"
    over_sr = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, SR_DAY, user_id=LUPITA)
    assert (over_sr.code, over_sr.reprojection) == ("sr_sales_on_or_after", None)
    assert (ticket(rig, a.id), ticket(rig, b.id)) == (None, None)

    done = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, second, user_id=LUPITA)
    assert done.code == "set" and done.reprojection is not None
    assert ticket(rig, a.id) is None and gap(rig, a.id) == "before cut-over"
    assert found(rig, b.id)["total"] == 4500 and gap(rig, b.id) is None

    moved = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, first, user_id=LUPITA)
    assert moved.code == "set"
    assert found(rig, a.id)["total"] == 2800 and gap(rig, a.id) is None
    assert found(rig, b.id)["total"] == 4500

    same = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, first, user_id=LUPITA)
    assert (same.code, same.reprojection) == ("unchanged", None)

    later = sales_approvals.set_cutover(
        rig.conn, rig.tenant, rig.here, second + dt.timedelta(days=1), user_id=OWNER
    )
    assert later.code == "set"
    assert (ticket(rig, a.id), ticket(rig, b.id)) == (None, None)
    assert (gap(rig, a.id), gap(rig, b.id)) == ("before cut-over", "before cut-over")

    removed = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, None, user_id=OWNER)
    assert removed.code == "set"
    assert (ticket(rig, a.id), ticket(rig, b.id)) == (None, None)

    changes = [
        (actor, was["cutover_date"], now["cutover_date"])
        for actor, _, was, now in audited(rig, "pos_sales.cutover_set", rig.here)
    ]
    assert changes == [
        (LUPITA, None, str(second)),
        (LUPITA, str(second), str(first)),
        (OWNER, str(first), str(second + dt.timedelta(days=1))),
        (OWNER, str(second + dt.timedelta(days=1)), None),
    ]
    assert [
        now["reason"] for _, _, _, now in audited(rig, "pos_sales.cutover_refused", rig.here)
    ] == [
        "location",
        "sr_sales_on_or_after",
    ]
