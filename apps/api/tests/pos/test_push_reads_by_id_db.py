"""TM-1655: the two push statements that check ids and folios read only what the push names.

`app.pos_push_order_ids_free` (an id of the document already belongs to another one) and
`app.pos_push_folio_twins` (another order of the location has the folio on the same business
date) answer as before: these tests pin the answers, edge cases included. The last ones guard the
reads: flagging the twins of a few pushed orders, or checking one order's ids, reads a handful of
blocks however full the day is, where the old queries read the location's orders once for each
order, or whole tables by a plan kept from when they were small.
"""

import datetime as dt
import statistics
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import T0, Rig, at
from sales_rig import edited, paid_order

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRejection

pytestmark = pytest.mark.db

DUPLICATE = p.SyncFlag.duplicate_folio
DAY_SIZE = 300  # orders on the day before the guarded push
# About 15 now; the old query read 1,100 to 88,000 for the same push, by its cached plan.
MOST_BLOCKS = 200
# One order's 3 ids and the order's own: 13 now (a primary key probe each).
MOST_ID_BLOCKS = 30  # the old query read 67, by a plan with seq scans


def flagged(rig: Rig, order_id: UUID) -> bool:
    stored = rig.stored(order_id)
    assert stored is not None
    return DUPLICATE in stored.flags


def twins(rig: Rig, device: UUID, orders: list[UUID]) -> set[UUID]:
    rows = rig.conn.execute("select app.pos_push_folio_twins(%s, %s)", (device, orders))
    found = {row[0] for row in rows}
    rig.conn.commit()
    return found


def test_a_folio_is_a_twin_only_on_the_same_location_and_business_date(rig: Rig) -> None:
    a, b, far = rig.device(), rig.device(), rig.device(rig.there)
    waiter = rig.person("waiter")
    folio = "Q-" + uuid4().hex[:6]
    first = rig.order(a, waiter, folio=folio)
    rig.push(a, orders=[first])
    yesterday = T0 - dt.timedelta(days=1)
    day_before = rig.order(
        b, waiter, folio=folio, opened_at=yesterday, business_date=yesterday.date()
    )
    elsewhere = rig.order(far, waiter, folio=folio, location_id=rig.there)
    rig.push(b, orders=[day_before])
    rig.push(far, orders=[elsewhere])
    stored = rig.stored(day_before.id)
    assert stored is not None and stored.business_date == yesterday.date()

    assert [flagged(rig, o.id) for o in (first, day_before, elsewhere)] == [False, False, False]

    twin = rig.order(b, waiter, folio=folio)  # another device, the same day and place
    answer = rig.push(b, orders=[twin])

    assert DUPLICATE in answer.results[0].flags
    assert [flagged(rig, o.id) for o in (first, twin, day_before, elsewhere)] == [
        True, True, False, False,
    ]  # fmt: skip


def test_twins_in_one_push_and_a_third_one_later(rig: Rig) -> None:
    a, c = rig.device(), rig.device()
    waiter = rig.person("waiter")
    folio = "Q-" + uuid4().hex[:6]
    one, two = rig.order(a, waiter, folio=folio), rig.order(a, waiter, folio=folio)
    lone = rig.order(a, waiter)

    answer = rig.push(a, orders=[one, two, lone])

    assert [DUPLICATE in r.flags for r in answer.results] == [True, True, False]
    # A third order with the folio flags only itself: the other two hold the flag already.
    three = rig.order(c, waiter, folio=folio)
    answer = rig.push(c, orders=[three])
    assert DUPLICATE in answer.results[0].flags
    assert twins(rig, c, [one.id, two.id, three.id, lone.id]) == set()  # nothing left to flag
    assert [flagged(rig, o.id) for o in (one, two, three, lone)] == [True, True, True, False]


def test_the_twins_of_an_order_pushed_again_are_answered_once(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    waiter = rig.person("waiter")
    folio = "Q-" + uuid4().hex[:6]
    first = rig.order(a, waiter, folio=folio)
    rig.push(a, orders=[first])
    # A twin stored before the flag could be set (as by a push that failed after it wrote).
    twin = rig.order(b, waiter, folio=folio)
    rig.push(b, orders=[twin])
    rig.conn.execute(
        "update public.pos_order set flags = '{}' where id = any(%s)", ([first.id, twin.id],)
    )
    rig.conn.commit()

    assert twins(rig, b, [twin.id, twin.id, uuid4()]) == {first.id, twin.id}
    assert twins(rig, b, [twin.id]) == set()
    # another location's device names this order: nothing of its own location matches
    assert twins(rig, rig.device(rig.there), [first.id]) == set()


def stolen(rig: Rig, kind: str, tablet: UUID, waiter: UUID, source: p.Order) -> p.Order:
    """A new paid order that carries the id of one of `source`'s checks, payments or events."""
    order = paid_order(rig, tablet, waiter, T0, 1500)
    if kind == "check":
        check = order.checks[0].model_copy(update={"id": source.checks[0].id})
        lines = [ln.model_copy(update={"check_id": check.id}) for ln in order.lines]
        pays = [y.model_copy(update={"check_id": check.id}) for y in order.payments]
        return edited(order, checks=[check], lines=lines, payments=pays)
    if kind == "payment":
        pay = order.payments[0].model_copy(update={"id": source.payments[0].id})
        return edited(order, payments=[pay])
    event = source.events[0].model_copy(update={"device_id": tablet})
    return edited(order, events=[event])


@pytest.mark.parametrize("kind", ["check", "payment", "event"])
def test_an_id_already_used_by_another_order_rejects_the_document(rig: Rig, kind: str) -> None:
    tablet, far = rig.device(), rig.device(rig.there)
    waiter = rig.person("waiter")
    sessions = [rig.session(tablet, waiter, at(-1))]
    printed = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.precheck_printed, at=T0, by=waiter, device_id=tablet
    )
    source = edited(paid_order(rig, tablet, waiter, T0, 2800), events=[printed])
    rig.push(tablet, orders=[source], sessions=sessions)
    copy = stolen(rig, kind, tablet, waiter, source)
    fine = paid_order(rig, tablet, waiter, T0, 900)

    answer = rig.push(tablet, orders=[copy, fine])

    assert [(r.outcome, r.code) for r in answer.results] == [
        (PushOutcome.rejected, PushRejection.invalid),
        (PushOutcome.applied, None),
    ]
    assert rig.stored(copy.id) is None and rig.stored(source.id) is not None
    # the order's own ids stay its own: pushed again, it is unchanged
    assert [r.outcome for r in rig.push(tablet, orders=[source]).results] == [PushOutcome.unchanged]
    # an id of an order at the tenant's other location is taken too
    theirs = paid_order(rig, far, waiter, T0, 1200)
    theirs = edited(theirs, location_id=rig.there)
    rig.push(far, orders=[theirs], sessions=[rig.session(far, waiter, at(-1))])
    line = rig.line(tablet, uuid4(), waiter).model_copy(update={"id": theirs.lines[0].id})
    taken = rig.order(tablet, waiter, [line], check=line.check_id)
    assert [r.code for r in rig.push(tablet, orders=[taken]).results] == [PushRejection.invalid]


def steady(reads: list[int]) -> float:
    """The calls' usual count: the median after the first one (which fills the caches). Each call
    plans its statements, so one that comes right after an autovacuum ANALYZE of a table it reads
    also reads the new statistics: a one-off, which the median leaves out (the old queries read
    many blocks on every call)."""
    return statistics.median(reads[1:])


def blocks_read(rig: Rig, device: UUID, orders: list[UUID]) -> int:
    row = rig.conn.execute(
        "explain (analyze, buffers, format json) select * from app.pos_push_folio_twins(%s, %s)",
        (device, orders),
    ).fetchone()
    rig.conn.commit()
    assert row is not None
    plan: dict[str, Any] = row[0][0]["Plan"]
    return int(plan["Shared Hit Blocks"]) + int(plan["Shared Read Blocks"])


def test_flagging_the_twins_of_a_push_reads_a_handful_of_blocks_on_a_full_day(rig: Rig) -> None:
    tablet, other = rig.device(), rig.device()
    waiter = rig.person("waiter")
    day = [rig.order(tablet, waiter) for _ in range(DAY_SIZE)]
    for start in range(0, DAY_SIZE, 100):
        rig.push(tablet, orders=day[start : start + 100])
    pushed = [rig.order(other, waiter, folio=day[0].folio), rig.order(other, waiter)]
    rig.push(other, orders=pushed)
    ids = [o.id for o in pushed]
    assert flagged(rig, day[0].id) and flagged(rig, pushed[0].id)

    # The first call fills the caches. Past the fifth on a connection, Postgres may keep one plan
    # for the connection (the old query's read the location's orders once for each order).
    reads = [blocks_read(rig, other, ids) for _ in range(6)]

    assert steady(reads) < MOST_BLOCKS, reads


def test_checking_an_orders_ids_reads_a_handful_of_blocks_on_a_full_day(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    day = [paid_order(rig, tablet, waiter, T0, 1500) for _ in range(DAY_SIZE)]
    for start in range(0, DAY_SIZE, 100):
        rig.push(tablet, orders=day[start : start + 100])
    explain = (
        "explain (analyze, buffers, format json)"
        " select app.pos_push_order_ids_free(%s, %s, %s::jsonb)"
    )
    # Its owner runs it, as the push's definers do; each document is stored, so its ids are free.
    with psycopg.connect(rig.db_url) as owner:
        reads = []
        for order in day[-6:]:
            doc = owner.execute(
                "select app.pos_order_document(%s, %s)::text", (rig.tenant, order.id)
            ).fetchone()
            assert doc is not None and doc[0] is not None
            row = owner.execute(explain, (rig.tenant, rig.here, doc[0])).fetchone()
            assert row is not None
            plan: dict[str, Any] = row[0][0]["Plan"]
            reads.append(int(plan["Shared Hit Blocks"]) + int(plan["Shared Read Blocks"]))

    assert steady(reads) < MOST_ID_BLOCKS, reads


def test_both_statements_are_planned_on_each_call(rig: Rig) -> None:
    """A plan kept for the connection from when the tables were small reads them whole once they
    grew; both functions plan their statements with the real ids and sizes on every call."""
    rows = rig.conn.execute(
        "select p.proname, p.proconfig from pg_proc p where p.pronamespace = 'app'::regnamespace"
        " and p.proname in ('pos_push_order_ids_free', 'pos_push_folio_twins') order by 1"
    ).fetchall()
    rig.conn.commit()
    assert [(name, "plan_cache_mode=force_custom_plan" in config) for name, config in rows] == [
        ("pos_push_folio_twins", True),
        ("pos_push_order_ids_free", True),
    ]
