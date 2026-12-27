"""What the hourly re-project job's database tests share: facts the database refuses, a paid
order whose facts were refused at its push (gap `refused`), spies on what the job does, and
chunks that only their order count ends."""

import datetime as dt
import math
from collections.abc import Collection
from typing import Any
from uuid import UUID

import pytest
from push_rig import Rig
from sales_rig import gap, on, paid_order

from mermia_api.pos import reproject_job, sales_facts, sales_reproject
from mermia_api.pos.reproject_chunk import Chunk
from tamal_contracts import pos as p

REAL_PROJECT = sales_facts.project


def by_count(orders: int) -> Chunk:
    """A chunk of exactly `orders` orders, for a test that asserts which orders each chunk did.

    A real chunk also ends once it has held the sync lock about `CHUNK_SECONDS`, and after its
    first order it predicts the next ones from that one: a first step of about 0.1 s ends it at one
    order. On a busy machine (other test runs alongside) that happens, the chunks shift and such a
    test fails at random (#1701). With no time limit the order count alone ends each chunk."""
    return Chunk(orders=orders, seconds=math.inf)


def _fields(facts: sales_facts.TicketFacts) -> dict[str, Any]:
    return {name: getattr(facts, name) for name in sales_facts.TicketFacts.__slots__}


def broken(document: p.Order) -> sales_facts.TicketFacts | None:
    """The facts the database refuses (a channel no ticket may have)."""
    facts = REAL_PROJECT(document)
    if facts is None:  # an open order has none
        return None
    return sales_facts.TicketFacts(**{**_fields(facts), "channel": "not_a_channel"})


def broken_for(orders: Collection[UUID]) -> Any:
    """`sales_facts.project` that breaks only these orders' facts."""

    def project(document: p.Order) -> sales_facts.TicketFacts | None:
        return broken(document) if document.id in orders else REAL_PROJECT(document)

    return project


def refused(rig: Rig, monkeypatch: pytest.MonkeyPatch, day: dt.date) -> p.Order:
    """A paid order of `day` whose facts the database refused at the push: gap `refused`."""
    tablet = rig.device()
    order = paid_order(rig, tablet, rig.person("cashier"), on(day), 2800)
    with monkeypatch.context() as m:
        m.setattr(sales_facts, "project", broken)
        rig.push(tablet, orders=[order])
    assert gap(rig, order.id) == "refused"
    return order


def listed_days(rig: Rig) -> int:
    """The location-days the job would re-project now (the seed's tenant may list days of its own
    besides the test's), so a test can pin `deferred` exactly."""
    days = {
        (g.location_id, g.business_date)
        for g in sales_reproject.gaps(rig.conn, rig.tenant)
        if reproject_job.heals(g.reason)
    }
    return len(days)


def days_of(conn: Any, order_ids: Collection[UUID]) -> set[dt.date]:
    """The business dates of these orders, read in the caller's transaction (the job passes only
    order ids to a chunk's calls, #375)."""
    rows = conn.execute(
        "select distinct business_date from public.pos_order where id = any(%s)",
        (list(order_ids),),
    ).fetchall()
    return {r[0] for r in rows}


Chunks = list[list[tuple[dt.date, UUID]]]


def chunks(monkeypatch: pytest.MonkeyPatch) -> Chunks:
    """The orders the job re-projects with their day, one list per transaction (each starts by
    trying the location's cut-over lock)."""
    seen: Chunks = []
    try_lock = reproject_job._try_cutover_lock
    reproject_in = sales_reproject.reproject_in

    def trying(conn: Any, tenant: UUID, location: UUID) -> bool:
        seen.append([])
        return try_lock(conn, tenant, location)

    def spy(conn: Any, tenant_id: UUID, **kwargs: Any) -> sales_reproject.Reprojection:
        done = reproject_in(conn, tenant_id, **kwargs)
        ids = list(kwargs["order_ids"])
        (day,) = days_of(conn, ids)  # a chunk of the job is one location-day
        seen[-1].extend((day, i) for i in (ids[: done.orders] if done.cut else ids))
        return done

    monkeypatch.setattr(reproject_job, "_try_cutover_lock", trying)
    monkeypatch.setattr(sales_reproject, "reproject_in", spy)
    return seen


def on_day(seen: Chunks, day: dt.date) -> list[list[UUID]]:
    """The chunks of `day` (the seed's tenant may list other days too)."""
    return [[o for _, o in c] for c in seen if c and all(d == day for d, _ in c)]
