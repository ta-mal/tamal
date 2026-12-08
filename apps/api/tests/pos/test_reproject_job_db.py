"""TM-313: the hourly job heals the POS sales facts without a person running Python.

`reproject_job.heal` reads each tenant's reconcile (`sales_reproject.gaps`) and re-projects the
location-days of the rows a re-project can change (refused, out of window or bounds, an unknown
item, missing or stale), one location-day per transaction, newest first, at most
`max_location_days` a tenant per run. It leaves the rows only a date, a person or a change of the
order changes (`before cut-over`, `held: ...`, `merged_away`, `payments_differ`). A location whose
cut-over date is being changed is skipped (`busy`), not waited for. What stays is logged with
counts only, and a refused or missing row whose order has not changed for over a day is logged at
ERROR.
"""

import datetime as dt
import logging
import threading
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from sales_rig import OWNER, edited, found, gap, on, paid_order, ticket

from mermia_api.pos import reproject_job, sales_facts, sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
Visit = tuple[UUID, tuple[dt.date | None, dt.date | None]]


def _fields(facts: sales_facts.TicketFacts) -> dict[str, Any]:
    return {name: getattr(facts, name) for name in sales_facts.TicketFacts.__slots__}


def _broken(document: p.Order) -> sales_facts.TicketFacts | None:
    """The facts the database refuses (a channel no ticket may have)."""
    facts = _REAL_PROJECT(document)
    if facts is None:  # an open order has none
        return None
    return sales_facts.TicketFacts(**{**_fields(facts), "channel": "not_a_channel"})


_REAL_PROJECT = sales_facts.project


def _refused(rig: Rig, monkeypatch: pytest.MonkeyPatch, day: dt.date) -> p.Order:
    """A paid order of `day` whose facts the database refused at the push: gap `refused`."""
    tablet = rig.device()
    order = paid_order(rig, tablet, rig.person("cashier"), on(day), 2800)
    with monkeypatch.context() as m:
        m.setattr(sales_facts, "project", _broken)
        rig.push(tablet, orders=[order])
    assert gap(rig, order.id) == "refused"
    return order


def _held(rig: Rig, day: dt.date) -> p.Order:
    """A paid order of `day`, cancelled by a waiter without `pos.void`: held, its ticket kept."""
    tablet = rig.device()
    order = paid_order(rig, tablet, rig.person("cashier"), on(day), 1500)
    rig.push(tablet, orders=[order])
    event = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.cancelled,
        at=on(day, 20),
        by=rig.person("waiter"),
        device_id=tablet,
    )
    cancelled = edited(
        order,
        status=p.OrderStatus.cancelled,
        cancelled_at=on(day, 20),
        events=[*order.events, event],
    )
    rig.push(tablet, orders=[cancelled])
    assert gap(rig, order.id) == "held: permission_missing"
    return order


def _spy(monkeypatch: pytest.MonkeyPatch) -> list[Visit]:
    """The location-days the job re-projects, in order."""
    visits: list[Visit] = []
    real = sales_reproject.reproject_in

    def spy(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        visits.append((kwargs["location_id"], kwargs["days"]))
        return real(conn, tenant_id, **kwargs)

    monkeypatch.setattr(sales_reproject, "reproject_in", spy)
    return visits


def _mine(visits: list[Visit], rig: Rig, days: set[dt.date]) -> list[Visit]:
    return [v for v in visits if v[0] == rig.here and v[1][0] in days]


def test_the_job_heals_refused_facts_and_leaves_what_only_a_person_or_a_date_changes(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused = _refused(rig, monkeypatch, DAY)
    held = _held(rig, DAY - dt.timedelta(days=1))
    early = dt.date(2026, 10, 1)  # before the location's cut-over date (2026-10-12)
    tablet = rig.device()
    before = paid_order(rig, tablet, rig.person("cashier"), on(early), 900)
    rig.push(tablet, orders=[before])
    assert gap(rig, before.id) == "before cut-over"
    visits = _spy(monkeypatch)

    result = reproject_job.heal(rig.conn, only=[rig.tenant])

    assert result.failed == {}
    run = result.tenants[rig.tenant]
    mine = _mine(visits, rig, {DAY, DAY - dt.timedelta(days=1), early})
    assert mine == [(rig.here, (DAY, DAY))]  # one location-day, one transaction
    assert found(rig, refused.id)["total"] == 2800
    assert gap(rig, refused.id) is None
    assert (gap(rig, held.id), gap(rig, before.id)) == (
        "held: permission_missing",
        "before cut-over",
    )
    assert run.healed >= 1 and run.skipped >= 2 and run.failed == 0


def test_a_second_run_finds_nothing_to_do_and_writes_nothing(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused = _refused(rig, monkeypatch, DAY)
    reproject_job.heal(rig.conn, only=[rig.tenant])
    healed = found(rig, refused.id)
    visits = _spy(monkeypatch)

    again = reproject_job.heal(rig.conn, only=[rig.tenant])

    assert _mine(visits, rig, {DAY}) == []
    assert found(rig, refused.id) == healed  # same row, same updated_at
    assert again.tenants[rig.tenant].failed == 0


def test_a_run_re_projects_at_most_its_cap_of_location_days_newest_first(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    older = _refused(rig, monkeypatch, DAY - dt.timedelta(days=2))
    newer = _refused(rig, monkeypatch, DAY)
    visits = _spy(monkeypatch)

    first = reproject_job.heal(rig.conn, only=[rig.tenant], max_location_days=1)

    assert visits == [(rig.here, (DAY, DAY))]
    run = first.tenants[rig.tenant]
    assert (run.location_days, run.deferred >= 1) == (1, True)
    assert (gap(rig, newer.id), gap(rig, older.id)) == (None, "refused")

    reproject_job.heal(rig.conn, only=[rig.tenant], max_location_days=1)  # the next hour
    assert gap(rig, older.id) is None


def test_a_location_whose_date_is_being_changed_is_skipped_not_waited_for(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused = _refused(rig, monkeypatch, DAY)
    with psycopg.connect(db_url) as person:
        person.execute("set role service_role")
        person.execute("set app.today = '2027-06-30'")
        answer = person.execute(
            "select app.pos_sales_set_cutover(%s, %s, %s, %s, 2000)",
            (rig.tenant, rig.here, dt.date(2026, 10, 13), OWNER),
        ).fetchone()
        assert answer is not None and answer[0]["code"] == "set"  # not committed yet

        busy = reproject_job.heal(rig.conn, only=[rig.tenant])

        assert busy.tenants[rig.tenant].busy >= 1
        assert busy.tenants[rig.tenant].failed == 0
        assert ticket(rig, refused.id) is None
        person.rollback()

    reproject_job.heal(rig.conn, only=[rig.tenant])
    assert gap(rig, refused.id) is None


def test_the_run_logs_counts_only_and_alerts_on_a_refused_row_older_than_a_day(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    stuck = _refused(rig, monkeypatch, DAY)
    fresh = _refused(rig, monkeypatch, DAY - dt.timedelta(days=1))
    rig.conn.execute("set local role postgres")
    rig.conn.execute("set local session_replication_role = replica")  # touch_row keeps out
    rig.conn.execute(
        "update public.pos_order set updated_at = now() - interval '2 days' where id = %s",
        (stuck.id,),
    )
    rig.conn.commit()
    monkeypatch.setattr(sales_facts, "project", _broken)  # still refused after the re-project
    caplog.set_level(logging.INFO, logger=reproject_job.__name__)

    result = reproject_job.heal(rig.conn, only=[rig.tenant])

    run = result.tenants[rig.tenant]
    assert run.stuck == 1 and run.stayed >= 2
    lines = [r for r in caplog.records if r.name == reproject_job.__name__]
    alerts = [r.getMessage() for r in lines if r.levelno == logging.ERROR]
    assert len(alerts) == 1 and str(rig.tenant) in alerts[0] and "1 refused or missing" in alerts[0]
    for record in lines:  # counts and the tenant's id only: no order, person or amount
        text = record.getMessage()
        assert str(stuck.id) not in text and str(fresh.id) not in text and "2800" not in text


def test_run_job_skips_while_another_run_holds_the_job_lock(rig: Rig, db_url: str) -> None:
    with psycopg.connect(db_url, autocommit=True) as other:
        other.execute(
            "select pg_advisory_lock(hashtextextended(%s, 0))", (reproject_job.JOB_LOCK_KEY,)
        )
        assert reproject_job.run_job(db_url) is None


def test_run_job_heals_as_service_role_and_logs_one_summary_line(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    refused = _refused(rig, monkeypatch, DAY)
    users: list[Any] = []
    real = reproject_job.heal

    def spy(conn: Any, **kwargs: Any) -> reproject_job.HealResult:
        users.append(conn.execute("select current_user").fetchone())
        conn.rollback()
        return real(conn, **kwargs)

    monkeypatch.setattr(reproject_job, "heal", spy)
    caplog.set_level(logging.INFO, logger=reproject_job.__name__)

    result = reproject_job.run_job(db_url, today=dt.date(2027, 6, 30))

    assert result is not None and result.failed == {}
    assert users == [("service_role",)]
    assert gap(rig, refused.id) is None
    summary = [r.getMessage() for r in caplog.records if " on 127.0.0.1:" in r.getMessage()]
    assert len(summary) == 1 and "healed" in summary[0] and "postgres:postgres" not in summary[0]


def test_a_held_order_stays_held_when_a_refused_one_on_its_day_is_healed(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused = _refused(rig, monkeypatch, DAY)
    held = _held(rig, DAY)

    result = reproject_job.heal(rig.conn, only=[rig.tenant])

    assert result.failed == {}
    assert gap(rig, refused.id) is None
    assert gap(rig, held.id) == "held: permission_missing"


def test_an_order_that_stays_held_is_logged_at_info_by_the_job_not_warned_every_hour(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    _refused(rig, monkeypatch, DAY)  # puts DAY on the job's list
    held = _held(rig, DAY)  # re-projected with its day, and still held after
    caplog.set_level(logging.INFO, logger=sales_reproject.__name__)
    caplog.clear()

    reproject_job.heal(rig.conn, only=[rig.tenant])

    lines = [
        r.levelno
        for r in caplog.records
        if r.name == sales_reproject.__name__ and str(held.id) in r.getMessage()
    ]
    assert lines == [logging.INFO]  # the job runs hourly: a WARNING would repeat every hour
    assert gap(rig, held.id) == "held: permission_missing"


def test_a_stop_request_ends_the_run_between_location_days(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    older = _refused(rig, monkeypatch, DAY - dt.timedelta(days=2))
    newer = _refused(rig, monkeypatch, DAY)
    stop = threading.Event()
    visits = _spy(monkeypatch)
    real = sales_reproject.reproject_in

    def then_stop(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        stop.set()  # the service shuts down while the first location-day runs
        return real(conn, tenant_id, **kwargs)

    monkeypatch.setattr(sales_reproject, "reproject_in", then_stop)

    result = reproject_job.heal(rig.conn, only=[rig.tenant], stop=stop)

    run = result.tenants[rig.tenant]
    assert _mine(visits, rig, {DAY, DAY - dt.timedelta(days=2)}) == [(rig.here, (DAY, DAY))]
    assert (gap(rig, newer.id), gap(rig, older.id)) == (None, "refused")  # left for the next run
    assert run.location_days == 1 and run.deferred >= 1 and run.failed == 0


def test_a_given_today_pins_the_reconcile_list_as_well_as_the_re_project(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    refused = _refused(rig, monkeypatch, DAY)
    pinned = dt.date(2027, 7, 1)  # not the session's app.today (2027-06-30, the sales_day fixture)
    seen: list[str | None] = []
    real = getattr(sales_reproject, "gaps_in", None)

    def spy(conn: Any, tenant_id: UUID, **kwargs: Any) -> list[sales_reproject.Gap]:
        row = conn.execute("select current_setting('app.today', true)").fetchone()
        seen.append(None if row is None else row[0])
        assert real is not None
        listed: list[sales_reproject.Gap] = real(conn, tenant_id, **kwargs)
        return listed

    monkeypatch.setattr(sales_reproject, "gaps_in", spy, raising=False)

    reproject_job.heal(rig.conn, only=[rig.tenant], today=pinned)

    assert seen == [pinned.isoformat()]  # the list read under the same date as the re-project
    assert gap(rig, refused.id) is None


def test_a_python_error_on_one_location_day_does_not_block_the_others(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    bad = _refused(rig, monkeypatch, DAY)
    good = _refused(rig, monkeypatch, DAY - dt.timedelta(days=1))
    real = sales_reproject.reproject_in

    def explode(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        if kwargs["days"] == (DAY, DAY):
            raise ValueError("secret value 2800")
        return real(conn, tenant_id, **kwargs)

    monkeypatch.setattr(sales_reproject, "reproject_in", explode)

    caplog.set_level(logging.INFO, logger=reproject_job.__name__)

    result = reproject_job.heal(rig.conn, only=[rig.tenant])

    assert result.failed == {} and result.tenants[rig.tenant].failed >= 1
    assert gap(rig, bad.id) == "refused"
    assert gap(rig, good.id) is None
    errors = [
        r for r in caplog.records if r.levelno == logging.ERROR and r.name == reproject_job.__name__
    ]
    assert len(errors) == 1 and str(DAY) in errors[0].getMessage()
    assert not any("2800" in r.getMessage() or "secret" in r.getMessage() for r in caplog.records)
