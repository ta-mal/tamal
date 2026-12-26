"""TM-177 (server half): the offline drill, scripted (docs/tamal/offline-drill.md).

Two devices at one location sell offline: 30 orders, with splits, voids, a cancelled order, a
cash-out and a shift close, four of the orders worked on by both devices at once
(`drill_service`). When the network comes back their pushes reach the real
`POST /v1/pos/sync/push` in another order in each run (`drill_rig.SCHEDULES`), with retries and
old copies. Each run checks the Tamal sync rules (CLAUDE.md, contract 03 section 5):

- the server refuses no document, and holds every order exactly once;
- it ends with the documents `merge_push` alone makes of the same pushes, which are the same
  for every arrival order (these three and 40 more shuffles);
- both devices pull the same documents;
- every line, payment and event either device wrote is still there, as written;
- the shared orders, both shift reports and the sales facts match the hand count to the
  centavo, once the register settles the shared orders and closes its shift.
"""

from collections.abc import Iterator
from uuid import UUID

import pytest
from conftest import CUTOVER
from drill_rig import (
    SCHEDULES,
    Reference,
    Sender,
    assert_nothing_rewritten,
    comparable,
    held,
    replayed,
    sales_facts,
    shuffles,
    stored_rows,
)
from drill_service import (
    BACK,
    CARD,
    CASH,
    COUNTED_B,
    EXPECTED_A,
    EXPECTED_B,
    FLOAT_A,
    PLATE,
    SHARED_TOTALS,
    SUPPLIER,
    TACO,
    Service,
    offline,
    online_push,
    settle,
    start,
)
from fastapi.testclient import TestClient
from push_rig import Rig, at
from route_rig import Clock, auth, client
from test_pos_sync_route_db import DeviceCopy, snapshot

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db


@pytest.fixture
def clock() -> Clock:
    return Clock(now=at(-55))


@pytest.fixture
def api(db_url: str, clock: Clock) -> Iterator[TestClient]:
    with client(db_url, clock) as c:
        yield c


@pytest.fixture
def cutover(rig: Rig) -> None:
    """The location's Tamal start date: no POS sale counts in the sales facts without one."""
    rig.conn.execute("set local role postgres")
    rig.conn.execute(
        "insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)"
        " values (%s, %s, %s)",
        (rig.tenant, rig.here, CUTOVER),
    )
    rig.conn.commit()


def in_memory(svc: Service) -> Reference:
    """`merge_push` alone, in the drill's order, after checking that every other order of
    arrival ends with the same documents."""
    pushes = {"A0": online_push(svc), **svc.pushes}
    first = replayed(svc.rig.here, pushes, ("A0", *SCHEDULES["each_device_in_turn"]))
    for schedule in [*SCHEDULES.values(), *shuffles(40)]:
        other = replayed(svc.rig.here, pushes, ("A0", *schedule))
        assert other.documents() == first.documents(), schedule
    return first


def assert_server_is(ref: Reference, svc: Service, copies: list[DeviceCopy]) -> None:
    """The server, and every device after a pull, hold exactly the reference's documents."""
    rig = svc.rig
    orders = [*(o.id for o in svc.shared), *svc.own]
    assert len(set(orders)) == 30
    assert {i: rig.stored(i) for i in orders} == {i: ref.orders[i] for i in orders}
    assert stored_rows(rig, orders) == (
        30,
        len({x.id for o in ref.orders.values() for x in o.lines}),
        len({x.id for o in ref.orders.values() for x in o.payments}),
    )
    first, *others = copies
    assert all(copy.docs == first.docs for copy in others), "the devices pulled different things"
    shifts = {i: comparable(first.docs["shifts"][i]) for i in ref.shifts}
    assert (shifts, {i: first.docs["cash_movements"][i] for i in ref.cash}) == ref.documents()[1:]
    assert {i: first.docs["orders"][i] for i in orders} == {i: ref.orders[i] for i in orders}
    flagged = [(o.folio, o.flags) for o in ref.orders.values() if o.flags]
    # #1602: two tablets handed S2 on at once: whose tips are whose is for a manager
    s2 = svc.shared[1].folio
    assert flagged == [(s2, [p.SyncFlag.hand_over_unverified])], "only the double hand-over"


def report(api: TestClient, token: str, shift: UUID) -> p.ShiftReport:
    answer = api.get(f"/v1/pos/shifts/{shift}/report", headers=auth(token))
    assert answer.status_code == 200, answer.text
    return p.ShiftReport.model_validate(answer.json())


@pytest.mark.parametrize("schedule", SCHEDULES)
@pytest.mark.usefixtures("cutover")
def test_two_devices_offline_end_the_same_and_the_books_add_up(
    rig: Rig, api: TestClient, clock: Clock, schedule: str
) -> None:
    svc = start(rig)
    wire = Sender(api, clock, svc)
    a0 = online_push(svc)
    wire.send(a0, at(-55), "drill-A0")
    clock.now = at(-52)
    copies = [DeviceCopy(snapshot(api, tab.token, rig.here)) for tab in (svc.a, svc.b)]
    offline(svc, dict(copies[0].docs["orders"]), dict(copies[1].docs["orders"]))

    wire.run(schedule, SCHEDULES[schedule], svc.pushes)

    refused = [(n, r) for n, rs in wire.answers for r in rs if r.outcome is PushOutcome.rejected]
    assert refused == [], "a sale that already happened was refused"
    ref = in_memory(svc)
    clock.now = at(BACK + 10)
    for copy, tab in zip(copies, (svc.a, svc.b), strict=True):
        copy.catch_up(api, tab.token, rig.here)
    assert_server_is(ref, svc, copies)
    assert_nothing_rewritten([a0, *svc.pushes.values()], ref.orders)
    merged = [ref.orders[o.id] for o in svc.shared]
    assert tuple(o.totals.total for o in merged) == SHARED_TOTALS
    s1, s2, s3, s4 = merged
    assert (s1.table_label, s1.note, s1.guests) == ("Terraza 2", "sin cebolla", 5)
    assert [x.void is not None for x in s1.lines] == [True, False], "the taco stays taken back"
    assert (s2.assigned_to, s2.note) == (svc.caro, "cumpleaños, sin picante"), "later changes"
    # S3, by hand: the plate and b's taco on the first check, a's taco paid on the second.
    first = svc.shared[2].checks[0].id
    on_check = sorted((x.check_id == first, x.price) for x in s3.lines)
    assert on_check == [(False, TACO), (True, TACO), (True, PLATE)]
    checks = [
        (c.id == first, c.seq, c.totals.total, c.totals.paid, c.totals.due) for c in s3.checks
    ]
    assert checks == [(True, 1, PLATE + TACO, 0, PLATE + TACO), (False, 2, TACO, TACO, 0)]
    assert [x.superseded_by is None for x in s4.lines] == [False, False, True]

    # Back online, the register settles the shared orders and closes its shift.
    paid, close = settle(svc, copies[0].docs["orders"])
    for push, minute in ((paid, 260), (close, 271)):
        answer = wire.send(push, at(minute), f"drill-{schedule}-{push.name}")
        assert {r.outcome for r in answer} <= {PushOutcome.merged, PushOutcome.unchanged}
        ref.push(push)
    clock.now = at(280)
    for copy, tab in zip(copies, (svc.a, svc.b), strict=True):
        copy.catch_up(api, tab.token, rig.here)
    assert_server_is(ref, svc, copies)

    a = report(api, svc.a.token, svc.shift_a.id)
    b = report(api, svc.b.token, svc.shift_b.id)
    assert (a.orders_closed, a.orders_cancelled, b.orders_closed, b.orders_cancelled) == (
        16, 1, 12, 1
    )  # fmt: skip
    assert (a.net_sales, a.tax, a.tips) == (226200, 31200, 3000)
    assert (b.net_sales, b.tax, b.tips) == (150800, 20800, 3000)
    assert (a.voids_count, a.voids_amount, b.voids_count, b.voids_amount) == (1, TACO, 1, TACO)
    assert a.by_method == [
        p.MethodTotal(method=CASH, count=13, amount=EXPECTED_A - FLOAT_A - 1000, tips=1000),
        p.MethodTotal(method=CARD, count=5, amount=75400, tips=2000),
    ]
    assert b.by_method == [
        p.MethodTotal(method=CASH, count=10, amount=10 * PLATE, tips=1000),
        p.MethodTotal(method=CARD, count=3, amount=3 * PLATE, tips=2000),
    ]
    assert [m.amount for m in b.cash_movements] == [SUPPLIER]
    assert (a.expected_cash, a.counted_cash, a.difference) == (EXPECTED_A, EXPECTED_A, 0)
    assert (b.expected_cash, b.counted_cash, b.difference) == (EXPECTED_B, COUNTED_B, -500)

    orders = [*(o.id for o in svc.shared), *svc.own]
    assert held(rig, orders) == 0, "no sale is held for a person"
    # 28 paid tickets: each device's own 12 (1,508.00 a device) and the four shared ones
    # (754.00); 30.00 of tips a device. A cancelled ticket is worth what was cancelled
    # (docs/decisions/data-model.md): one taco each, 3,770.00 of sales in all.
    assert sales_facts(rig, orders) == {
        "paid": (28, 2 * 150800 + sum(SHARED_TOTALS), 6000),
        "cancelled": (2, 2 * TACO, 0),
    }
