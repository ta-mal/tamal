"""TM-314: moving a location's Tamal start date re-projects the days it moves in short chunks.

- The date change commits on its own, with its audit row and a pending marker for the location
  (`public.pos_sales_cutover_pending`: the days to re-count and how far the re-count got); the
  re-count then runs in chunks of one transaction each, like the hourly job's (#352), so a push of
  the location waits at most about a quarter of a second for it, however many days moved.
- Half done is safe: the days still pending are listed in the reconcile (`cut-over pending`), no
  SR batch of those days applies, and a crash leaves the marker for the next run (the hourly job,
  or `sales_approvals.finish_cutover`) to finish. The orders are re-counted in business-date
  order, so at any moment the days before the re-count's day are all on the new date, the days
  after it all on the old one, and SR and POS never both count a day.
- No move is refused for its size any more (`too_many_orders` is gone).
"""

import datetime as dt
import threading
import time
from collections.abc import Callable, Iterator
from typing import Any
from uuid import UUID

import psycopg
import pytest
from push_rig import Rig
from reproject_rig import by_count
from sales_rig import OWNER, audited, gap, on, paid_order, summary, ticket

from mermia_api.pos import (
    cutover_drain,
    push_apply,
    reproject_chunk,
    reproject_job,
    sales_approvals,
    sales_reproject,
)
from mermia_api.pos.reproject_job import Chunk
from mermia_contracts.rpc import RECOUNTING_RPC_MESSAGE
from tamal_contracts import pos as p

pytestmark = pytest.mark.db

TODAY = dt.date(2027, 6, 30)
FIRST = TODAY - dt.timedelta(days=30)
"""The first of the 30 busy days, inside the location's window (its first device: 2026-11-03)."""
BUSY_DAYS = 30
PER_DAY = 80
"""30 days of 80 paid orders: 2,400 orders, past the 2,000 a move could re-count before #314."""
PUSH_WAIT = "1s"
"""The probe's lock wait, as in the hourly job's test (#352): a real push waits 10 s, and the cloud
is 2 to 5 times slower than this machine."""


@pytest.fixture(autouse=True)
def no_date(conn: psycopg.Connection[Any], rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    """Days up to mid-2027 are inside the window, every push carries its PIN sessions, and the
    location starts with no Tamal start date (its POS orders count nowhere yet).

    Filling the days takes up to 24 pushes of 100 orders; a slow runner can take more than a
    push's real 8 s cap (`transaction_timeout`) for one of them and the server ends the connection
    (CI, 2026-12-11, #575). The setup is not under test: no cap for these tests' pushes."""
    monkeypatch.setattr(push_apply, "PUSH_TIMEOUT", "0")
    conn.execute("set app.today = '2027-06-30'")
    conn.commit()
    rig.prove = True


def _sell(rig: Rig, days: list[dt.date], per_day: int) -> list[p.Order]:
    tablet, cashier = rig.device(), rig.person("cashier")
    orders: list[p.Order] = []
    for day in days:
        # one day's pushes on that day (TM-2153: an honest tablet pushes after its work, and a
        # PIN session stands behind work only while the server's clock is in its window)
        sold = [paid_order(rig, tablet, cashier, on(day), 2800) for _ in range(per_day)]
        for start in range(0, len(sold), 100):
            rig.push(tablet, orders=sold[start : start + 100])
        orders += sold
    return sorted(orders, key=lambda o: (o.business_date, o.id))  # the re-count's order


def _tickets(conn: psycopg.Connection[Any], tenant: UUID, location: UUID) -> dict[dt.date, int]:
    """The location's POS tickets per business date, as committed."""
    rows = conn.execute(
        """select t.business_date, count(*) from public.sale_ticket t
           join public.source s on s.id = t.source_id and s.kind = 'mermia_pos'
           where t.tenant_id = %s and t.location_id = %s and t.business_date >= %s
           group by 1""",
        (tenant, location, FIRST - dt.timedelta(days=5)),
    ).fetchall()
    conn.rollback()
    return {r[0]: int(r[1]) for r in rows}


def _pending(rig: Rig) -> tuple[dt.date, dt.date] | None:
    row = rig.conn.execute(
        "select from_date, to_date from public.pos_sales_cutover_pending"
        " where tenant_id = %s and location_id = %s",
        (rig.tenant, rig.here),
    ).fetchone()
    rig.conn.rollback()
    return None if row is None else (row[0], row[1])


def _cutover(rig: Rig) -> dt.date | None:
    row = rig.conn.execute(
        "select cutover_date from public.pos_sales_cutover"
        " where tenant_id = %s and location_id = %s",
        (rig.tenant, rig.here),
    ).fetchone()
    rig.conn.rollback()
    return None if row is None else row[0]


def _fails_once_at(monkeypatch: pytest.MonkeyPatch, order: UUID) -> None:
    """The re-count fails once (a push held the location past the lock wait) at the call that
    would re-count `order`. Before #314 the move re-counted every day in one call."""
    real = sales_reproject.reproject_in
    fired: list[bool] = []

    def flaky(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        ids = kwargs.get("order_ids") or ()
        if not fired and (order in ids or kwargs.get("location_id") is not None):
            fired.append(True)
            raise psycopg.errors.LockNotAvailable("a push holds the location")
        return real(conn, tenant_id, **kwargs)

    monkeypatch.setattr(sales_reproject, "reproject_in", flaky)


@pytest.fixture
def watcher(db_url: str) -> Iterator[psycopg.Connection[Any]]:
    """A second connection that sees only what is committed."""
    with psycopg.connect(db_url) as c:
        yield c


def test_a_move_over_30_busy_days_lets_a_push_in_within_its_wait(
    rig: Rig,
    db_url: str,
    monkeypatch: pytest.MonkeyPatch,
    record_property: Callable[[str, object], None],
) -> None:
    days = [FIRST + dt.timedelta(days=n) for n in range(BUSY_DAYS)]
    orders = _sell(rig, days, PER_DAY)
    late_tablet, late_cashier = rig.device(), rig.person("cashier")
    late = paid_order(rig, late_tablet, late_cashier, on(days[-1], 20), 4500)
    # its PIN sessions now: during the move only the second connection may be used
    rig.push(late_tablet, sessions=rig._sessions_behind(late_tablet, [late]))
    rig.prove = False
    # before #314 a move this size was refused; lift that cap so the old code shows its wait
    monkeypatch.setattr(sales_approvals, "MAX_REPROJECT_ORDERS", 100_000, raising=False)
    outcome: list[Any] = []
    move_ended: list[float] = []
    chunk_sizes: list[int] = []  # orders listed for each chunk, counted not timed (#419)
    real_run_chunk = reproject_chunk.run_chunk

    def counting_run_chunk(conn: Any, tenant: UUID, ids: list[UUID], *rest: Any, **kw: Any) -> Any:
        chunk_sizes.append(len(ids))
        return real_run_chunk(conn, tenant, ids, *rest, **kw)

    monkeypatch.setattr(cutover_drain, "run_chunk", counting_run_chunk, raising=True)

    def move() -> None:
        try:
            outcome.append(
                sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER)
            )
        except Exception as error:  # surfaced by the assertion below
            outcome.append(error)
        move_ended.append(time.perf_counter())

    worker = threading.Thread(target=move)
    push_ended = 0.0
    waits: list[float] = []
    refusals = 0
    pushed: list[tuple[float, str]] = []
    with (
        psycopg.connect(db_url, autocommit=True) as probe,
        psycopg.connect(db_url) as pusher,
    ):
        probe.execute("set role service_role")
        pusher.execute("set role service_role")
        pusher.execute("set app.today = '2027-06-30'")
        pusher.commit()
        started = time.perf_counter()
        worker.start()
        while worker.is_alive():
            began = time.perf_counter()
            try:
                with probe.transaction():
                    probe.execute(f"set local lock_timeout = '{PUSH_WAIT}'")
                    probe.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
            except psycopg.errors.LockNotAvailable:
                refusals += 1
            waits.append(time.perf_counter() - began)
            if len(waits) == 5 and worker.is_alive():  # a real push while the move runs
                began = time.perf_counter()
                answer = rig.push(late_tablet, orders=[late], conn=pusher, location=rig.here)
                pushed.append((time.perf_counter() - began, answer.results[0].outcome.value))
                push_ended = time.perf_counter()
            time.sleep(0.005)
        worker.join()
        moved_in = time.perf_counter() - started

    record_property("probe_longest_wait_s", round(max(waits), 3))
    record_property("probe_waits", len(waits))
    record_property("push_s", round(pushed[0][0], 3) if pushed else None)
    record_property("move_s", round(moved_in, 2))
    if outcome and isinstance(outcome[0], sales_approvals.Approval):
        record_property("longest_hold_s", round(outcome[0].longest_hold_s, 3))
    assert refusals == 0, f"{refusals} pushes timed out; longest wait {max(waits):.2f}s"
    assert pushed and pushed[0][1] == "applied"
    # Ordering, not a wall-clock bound (#398): the push, started while the move ran, was answered
    # before the move's re-count finished. Without chunks the push waits for the whole move.
    assert push_ended < move_ended[0], f"the push ended {push_ended - move_ended[0]:+.2f}s late"
    assert len(outcome) == 1 and isinstance(outcome[0], sales_approvals.Approval), outcome
    done = outcome[0]
    assert done.code == "set" and done.reprojection is not None
    assert not done.reprojection.cut  # finished inline
    assert done.reprojection.orders >= len(orders)
    # The move ran in many short chunks, never one transaction for all of it. Counted in orders,
    # not seconds, so a slow runner cannot trip it (#419; a time-boxed chunk only gets smaller).
    assert sum(chunk_sizes) >= len(orders), chunk_sizes
    assert len(chunk_sizes) >= 4, chunk_sizes
    assert max(chunk_sizes) <= len(orders) / 4, chunk_sizes
    assert done.longest_hold_s > 0, done.longest_hold_s  # a chunk did hold the lock
    assert _pending(rig) is None
    counted = _tickets(rig.conn, rig.tenant, rig.here)
    assert sum(counted.values()) == len(orders) + 1  # and the push's own order
    assert all(counted[d] >= PER_DAY for d in days)


def test_the_date_change_commits_with_its_audit_row_and_a_failed_re_count_resumes(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    days = [FIRST, FIRST + dt.timedelta(days=1), FIRST + dt.timedelta(days=2)]
    orders = _sell(rig, days, 4)
    _fails_once_at(monkeypatch, orders[10].id)

    done = sales_approvals.set_cutover(
        rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER, chunk=by_count(5)
    )

    assert done.code == "set" and done.reprojection is not None and done.reprojection.cut
    assert _cutover(rig) == FIRST  # committed before the re-count
    actor, _, before, after = audited(rig, "pos_sales.cutover_set", rig.here)[-1]
    assert (actor, before["cutover_date"], after["cutover_date"]) == (OWNER, None, str(FIRST))
    assert _pending(rig) == (FIRST, TODAY + dt.timedelta(days=1))
    # the two committed chunks count; the rest is listed as pending, not as a wrong reason
    assert [ticket(rig, o.id) is not None for o in orders] == [True] * 10 + [False] * 2
    assert [gap(rig, o.id) for o in orders[10:]] == ["cut-over pending"] * 2
    assert all(gap(rig, o.id) is None for o in orders[:10])

    again = sales_approvals.finish_cutover(rig.conn, rig.tenant, rig.here)

    assert again.outcome == "done"
    assert _pending(rig) is None
    assert all(ticket(rig, o.id) is not None for o in orders)
    assert all(gap(rig, o.id) is None for o in orders)


def test_while_days_go_back_to_sr_no_sr_batch_of_them_applies(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    days = [FIRST, FIRST + dt.timedelta(days=1), FIRST + dt.timedelta(days=2)]
    orders = _sell(rig, days, 4)
    assert (
        sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER).code
        == "set"
    )
    _fails_once_at(monkeypatch, orders[6].id)

    removed = sales_approvals.set_cutover(
        rig.conn, rig.tenant, rig.here, None, user_id=OWNER, chunk=by_count(5)
    )

    assert removed.code == "set" and _cutover(rig) is None
    assert _pending(rig) == (FIRST, TODAY + dt.timedelta(days=1))
    # the first chunk (day 1 and one order of day 2) went back to SR; the rest still counts POS,
    # and no SR batch of those days may apply meanwhile: never both on one day
    assert [ticket(rig, o.id) is None for o in orders] == [True] * 5 + [False] * 7
    assert [gap(rig, o.id) for o in orders[5:]] == ["cut-over pending"] * 7
    with psycopg.connect(db_url) as sr:
        with pytest.raises(psycopg.errors.ObjectNotInPrerequisiteState, match="re-count"):
            _apply_sr_day(sr, rig, days[2])
        sr.rollback()

    assert sales_approvals.finish_cutover(rig.conn, rig.tenant, rig.here).outcome == "done"

    assert all(ticket(rig, o.id) is None for o in orders)
    assert all(gap(rig, o.id) == "before cut-over" for o in orders)
    with psycopg.connect(db_url) as sr:
        _apply_sr_day(sr, rig, days[2])  # the day is SR's now
        sr.rollback()


def test_the_re_count_goes_day_by_day_so_only_its_own_day_is_part_way(
    rig: Rig, watcher: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    days = [FIRST, FIRST + dt.timedelta(days=1), FIRST + dt.timedelta(days=2)]
    _sell(rig, days, 4)
    seen: list[dict[dt.date, int]] = []
    read: list[dict[str, Any]] = []
    try_lock = reproject_chunk.try_cutover_lock

    def snapshot(conn: Any, tenant: UUID, location: UUID) -> bool:
        seen.append(_tickets(watcher, rig.tenant, rig.here))  # what readers see between chunks
        read.append(summary(watcher, rig, days[0], days[-1]))  # and what a reader answers
        return try_lock(conn, tenant, location)

    monkeypatch.setattr(cutover_drain, "try_cutover_lock", snapshot)

    done = sales_approvals.set_cutover(
        rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER, chunk=Chunk(orders=3)
    )

    assert done.code == "set"
    assert len(seen) >= 4
    for counted in seen:
        shape = [counted.get(d, 0) for d in days]
        part_way = [n for n in shape if 0 < n < 4]
        assert len(part_way) <= 1, shape
        assert shape == sorted(shape, reverse=True), shape  # done days first, then the rest
    # every day is still being re-counted: no reader counts any of them, and none says "no data"
    recounting = {"code": "no_data", "message": RECOUNTING_RPC_MESSAGE}
    assert all(not r["ok"] and r["error"] == recounting for r in read), read
    after = summary(watcher, rig, days[0], days[-1])
    assert after["ok"] and after["data"]["tickets"] == 12
    assert all(f["code"] != "missing_days" for f in after["flags"]), after


def test_a_second_move_while_one_is_pending_re_counts_both_ranges(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    days = [FIRST + dt.timedelta(days=n) for n in range(4)]
    orders = _sell(rig, days, 3)
    _fails_once_at(monkeypatch, orders[3].id)
    first = sales_approvals.set_cutover(
        rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER, chunk=Chunk(orders=3)
    )
    assert first.code == "set" and _pending(rig) == (FIRST, TODAY + dt.timedelta(days=1))

    second = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, days[2], user_id=OWNER)

    assert second.code == "set" and _pending(rig) is None
    by_day = {
        d: [ticket(rig, o.id) is not None for o in orders if o.business_date == d] for d in days
    }
    assert by_day == {
        days[0]: [False] * 3,
        days[1]: [False] * 3,
        days[2]: [True] * 3,
        days[3]: [True] * 3,
    }


def test_the_hourly_job_finishes_a_move_a_crash_left_pending(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    days = [FIRST, FIRST + dt.timedelta(days=1)]
    orders = _sell(rig, days, 4)
    _fails_once_at(monkeypatch, orders[0].id)
    left = sales_approvals.set_cutover(rig.conn, rig.tenant, rig.here, FIRST, user_id=OWNER)
    assert left.code == "set" and _pending(rig) is not None
    assert all(gap(rig, o.id) == "cut-over pending" for o in orders)

    result = reproject_job.heal(rig.conn, only=[rig.tenant])

    run = result.tenants[rig.tenant]
    assert (run.moves_done, run.moves_left, run.failed) == (1, 0, 0)
    assert _pending(rig) is None
    assert all(ticket(rig, o.id) is not None for o in orders)


def _apply_sr_day(conn: psycopg.Connection[Any], rig: Rig, day: dt.date) -> None:
    """An SR sales batch of `day` becomes applied at the rig's location (as the loader does)."""
    sr = conn.execute(
        """select source_id, parser, split_part(slice_key, ':', 1) || ':'
                  || split_part(slice_key, ':', 2) from public.import_batch
           where tenant_id = %s and location_id = %s and status = 'applied'
             and parser <> 'tamal_pos@v1'
             and slice_key ~ ':\\d{4}-\\d{2}-\\d{2}:\\d{4}-\\d{2}-\\d{2}$'
           order by id limit 1""",
        (rig.tenant, rig.here),
    ).fetchone()
    assert sr is not None, "the seed has an applied SR sales batch at the location"
    conn.execute(
        """insert into public.import_batch
             (tenant_id, source_id, location_id, parser, slice_key, status, applied_at)
           values (%s, %s, %s, %s, %s, 'applied', now())""",
        (rig.tenant, sr[0], rig.here, sr[1], f"{sr[2]}:{day}:{day}"),
    )
