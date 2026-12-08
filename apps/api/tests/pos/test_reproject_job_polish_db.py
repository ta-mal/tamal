"""TM-369, TM-370, TM-372, TM-373: small fixes to the hourly re-project job (`reproject_job`).

- #369: an order whose facts the database refuses on every projection is logged at ERROR once,
  the run that first refuses it; the hourly runs after that log it at INFO (the tenant's `stuck`
  line keeps the alert) and the run's counts still show it.
- #370: a run a shutdown cut short says so in its summary line, and its counts are exact.
- #372: a chunk that fails still counts toward the longest hold of the sync lock.
- #373: a chunk lists its orders in one call and takes the sync lock once.
"""

import datetime as dt
import logging
from typing import Any
from uuid import UUID

import pytest
from push_rig import Rig
from reproject_rig import broken, broken_for, refused
from sales_rig import gap, on, paid_order

from mermia_api.pos import reproject_job, sales_facts, sales_reproject

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
REFUSALS = "pos sales facts of order"


def _levels(caplog: pytest.LogCaptureFixture, order_id: UUID) -> list[int]:
    """The levels of the lines that say the order's facts were refused."""
    return [
        r.levelno
        for r in caplog.records
        if r.name == sales_reproject.__name__
        and REFUSALS in r.getMessage()
        and "not written" in r.getMessage()
        and str(order_id) in r.getMessage()
    ]


def _missing(rig: Rig, monkeypatch: pytest.MonkeyPatch, day: dt.date) -> Any:
    """A paid order of `day` with no ticket (its push wrote no facts): gap `missing`."""
    tablet = rig.device()
    order = paid_order(rig, tablet, rig.person("cashier"), on(day), 2800)
    with monkeypatch.context() as m:
        m.setattr(sales_facts, "project", lambda document: None)
        rig.push(tablet, orders=[order])
    assert gap(rig, order.id) == "missing"
    return order


def test_an_order_already_refused_is_not_logged_at_error_again_every_hour(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    order = refused(rig, monkeypatch, DAY)  # refused at its push: the push logged the ERROR
    monkeypatch.setattr(sales_facts, "project", broken)  # and refused again on every re-project
    caplog.set_level(logging.INFO, logger=sales_reproject.__name__)
    caplog.clear()

    first = reproject_job.heal(rig.conn, only=[rig.tenant])
    second = reproject_job.heal(rig.conn, only=[rig.tenant])

    assert _levels(caplog, order.id) == [logging.INFO, logging.INFO]
    assert gap(rig, order.id) == "refused"
    for result in (first, second):  # still visible in the run's counts
        assert result.tenants[rig.tenant].stayed >= 1


def test_the_first_refusal_of_an_order_the_job_projects_stays_at_error_once(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    order = _missing(rig, monkeypatch, DAY)  # a new fault when the job first projects it
    monkeypatch.setattr(sales_facts, "project", broken_for({order.id}))
    caplog.set_level(logging.INFO, logger=sales_reproject.__name__)
    caplog.clear()

    reproject_job.heal(rig.conn, only=[rig.tenant])
    assert _levels(caplog, order.id) == [logging.ERROR]
    assert gap(rig, order.id) == "refused"

    caplog.clear()
    again = reproject_job.heal(rig.conn, only=[rig.tenant])
    assert _levels(caplog, order.id) == [logging.INFO]  # the same fault, an hour later
    assert again.tenants[rig.tenant].stayed >= 1


def test_the_pushes_own_refusal_is_still_logged_at_error(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger=sales_reproject.__name__)
    order = refused(rig, monkeypatch, DAY)
    assert _levels(caplog, order.id) == [logging.ERROR]
