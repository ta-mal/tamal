"""#393: the hourly job re-counts a pending start-date move a few chunks a location per run, and
a move to the date a location already has still finishes a re-count a crash left.

- `reproject_job._finish_moves` used to drain every pending move to its end before anything else
  ran, so one huge move (a year of orders) held up every other tenant's heal for minutes. Now
  each location gets at most `max_move_chunks` chunks a run; the rest waits for the next run, and
  the readers keep flagging its days as missing until then.
- `sales_approvals.set_cutover` used to return at once on `unchanged`, leaving a pending row a
  crash left behind for the hourly job; now it re-counts it (safe with nothing pending).
"""

import datetime as dt
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig
from sales_rig import OWNER, gap, ticket
from test_cutover_batches_db import FIRST, _fails_once_at, _pending, _sell
from test_reproject_job_polish_db import _drop_tenant, _second_tenant

from mermia_api.pos import reproject_job, sales_approvals
from mermia_api.pos.cutover_drain import Drained
from mermia_api.pos.reproject_job import Chunk

pytestmark = pytest.mark.db

DAYS = [FIRST, FIRST + dt.timedelta(days=1), FIRST + dt.timedelta(days=2)]


@pytest.fixture(autouse=True)
def no_date(conn: psycopg.Connection[Any], rig: Rig) -> None:
    """As in test_cutover_batches_db: days up to mid-2027 are inside the window, pushes carry
    their PIN sessions, and the location starts with no Tamal start date."""
    conn.execute("set app.today = '2027-06-30'")
    conn.commit()
    rig.prove = True


def _left_pending(rig: Rig, monkeypatch: pytest.MonkeyPatch, per_day: int) -> list[Any]:
    """Orders of `DAYS` and a move to `FIRST` whose re-count failed at its first chunk: the date
    stands and every order is `cut-over pending`."""
    orders = _sell(rig, DAYS, per_day)
    _fails_once_at(monkeypatch, orders[0].id)
    left = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER)
    assert left.code == "set" and left.reprojection is not None and left.reprojection.cut
    assert all(gap(rig, o.id) == "cut-over pending" for o in orders)
    return orders


def test_a_large_pending_move_does_not_hold_up_the_next_tenant(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    orders = _left_pending(rig, monkeypatch, per_day=6)  # 18 orders: 6 chunks of 3
    other = _second_tenant(db_url)
    pending_when_reached: dict[UUID, bool] = {}
    real = reproject_job._heal_tenant

    def spy(conn: Any, tenant: UUID, *args: Any) -> reproject_job.TenantHeal:
        with psycopg.connect(db_url) as watcher:  # what is committed when the tenant's turn comes
            row = watcher.execute(
                "select 1 from public.pos_sales_cutover_pending"
                " where tenant_id = %s and location_id = %s",
                (rig.tenant, rig.here),
            ).fetchone()
        pending_when_reached[tenant] = row is not None
        return real(conn, tenant, *args)

    monkeypatch.setattr(reproject_job, "_heal_tenant", spy)
    try:
        result = reproject_job.heal(
            rig.conn,
            only=[rig.tenant, other],
            chunk=Chunk(orders=3),
            max_move_chunks=2,
            move_budget_s=0,  # the cap alone (#399 has its own tests)
        )

        assert list(result.tenants) == [rig.tenant, other] and not result.failed
        assert pending_when_reached[other]  # its turn came while the move was still pending
        run = result.tenants[rig.tenant]
        assert (run.moves_done, run.moves_left) == (0, 1)
        # two chunks of three orders this run; the rest is still pending and listed as such
        assert [ticket(rig, o.id) is not None for o in orders] == [True] * 6 + [False] * 12
        assert all(gap(rig, o.id) == "cut-over pending" for o in orders[6:])
        assert _pending(rig) is not None
    finally:
        _drop_tenant(db_url, other)

    monkeypatch.setattr(reproject_job, "_heal_tenant", real)
    for _ in range(2):  # the next runs carry on where this one stopped
        reproject_job.heal(
            rig.conn, only=[rig.tenant], chunk=Chunk(orders=3), max_move_chunks=2, move_budget_s=0
        )
    assert _pending(rig) is None
    assert all(ticket(rig, o.id) is not None for o in orders)


def test_the_cap_does_not_cut_a_move_that_fits(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    orders = _left_pending(rig, monkeypatch, per_day=2)  # 6 orders: 2 chunks of 3

    result = reproject_job.heal(
        rig.conn, only=[rig.tenant], chunk=Chunk(orders=3), max_move_chunks=2, move_budget_s=0
    )

    assert (result.tenants[rig.tenant].moves_done, result.tenants[rig.tenant].moves_left) == (1, 0)
    assert _pending(rig) is None
    assert all(ticket(rig, o.id) is not None for o in orders)


def test_the_cap_must_be_at_least_one_chunk(rig: Rig) -> None:
    with pytest.raises(ValueError, match="max_move_chunks"):
        reproject_job.heal(rig.conn, only=[rig.tenant], max_move_chunks=0)


def test_setting_the_date_a_location_already_has_finishes_a_re_count_a_crash_left(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    orders = _left_pending(rig, monkeypatch, per_day=2)

    again = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER)

    assert again.code == "unchanged"
    assert again.reprojection is not None and not again.reprojection.cut
    assert again.reprojection.orders == len(orders)
    assert _pending(rig) is None
    assert all(ticket(rig, o.id) is not None for o in orders)
    assert all(gap(rig, o.id) is None for o in orders)


def test_setting_the_same_date_with_nothing_pending_re_counts_nothing(rig: Rig) -> None:
    _sell(rig, DAYS[:1], 2)
    assert sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER).code
    assert _pending(rig) is None

    again = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER)

    assert (again.code, again.reprojection) == ("unchanged", None)


def test_a_busy_lock_with_nothing_pending_does_not_report_a_cut_re_count(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#400: an SR apply holds the cut-over lock the moment `unchanged` looks for a re-count:
    `finish_cutover` answers `busy` with 0 orders, but there was nothing to re-count."""
    _sell(rig, DAYS[:1], 2)
    assert sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER).code
    assert _pending(rig) is None
    busy = Drained("busy", 0, 0, 0.0)
    monkeypatch.setattr(sales_approvals, "finish_cutover", lambda *a, **k: busy)

    again = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER)

    assert (again.code, again.reprojection) == ("unchanged", None)


def test_a_busy_lock_with_a_re_count_pending_still_reports_it_cut(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    _left_pending(rig, monkeypatch, per_day=2)
    busy = Drained("busy", 0, 0, 0.0)
    monkeypatch.setattr(sales_approvals, "finish_cutover", lambda *a, **k: busy)

    again = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER)

    assert again.code == "unchanged"
    assert again.reprojection is not None and again.reprojection.cut
