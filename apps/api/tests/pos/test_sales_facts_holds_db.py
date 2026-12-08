"""TM-291 round 3 (ERMO, 2026-12-08, decision 1): a flagged change holds the sales facts clean.

A change that leaves its order flagged `permission_missing`, `sync_conflict` or
`identity_unverified` (a reopen or a cancel after payment without the permission, a closed order
that owes money, work no PIN proves), or that merges away an order that still has live lines or
payments, never changes the sales facts: they keep the order's last clean version, or none for a
new order. The reconcile lists the order as `held: <flag>`. An owner, admin or manager of the
order's location clears the hold (`sales_approvals.clear_hold`, audit-logged), which approves the
order as it stands and re-projects it; a later flagged change is held again.
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import IVAN, LUPITA, OWNER, audited, edited, found, gap, on, paid_order, ticket

from mermia_api.pos import sales_approvals
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 5, 1)


def _event(kind: p.OrderEventKind, by: UUID, device: UUID, when: dt.datetime) -> p.OrderEvent:
    return p.OrderEvent(id=uuid4(), kind=kind, at=when, by=by, device_id=device)


def test_a_reopen_without_the_permission_keeps_the_paid_ticket(rig: Rig) -> None:
    tablet = rig.device()
    cashier, waiter = rig.person("cashier"), rig.person("waiter")
    order = paid_order(rig, tablet, cashier, on(DAY), 2800, 4500)
    rig.push(tablet, orders=[order])
    before = found(rig, order.id)

    later = on(DAY, 18)
    reopened = edited(
        order, status=p.OrderStatus.open, reopen_count=1,
        events=[*order.events, _event(p.OrderEventKind.reopened, waiter, tablet, later)],
    )  # fmt: skip
    answer = rig.push(tablet, orders=[reopened])

    assert p.SyncFlag.permission_missing in answer.results[0].flags
    assert found(rig, order.id) == before  # the paid ticket stands, unchanged
    assert gap(rig, order.id) == "held: permission_missing"


def test_a_cancel_after_payment_keeps_the_paid_ticket(rig: Rig) -> None:
    tablet = rig.device()
    cashier, waiter = rig.person("cashier"), rig.person("waiter")
    order = paid_order(rig, tablet, cashier, on(DAY + dt.timedelta(days=1)), 2800)
    rig.push(tablet, orders=[order])
    before = found(rig, order.id)

    later = on(DAY + dt.timedelta(days=1), 20)
    cancelled = edited(
        order, status=p.OrderStatus.cancelled, cancelled_at=later,
        events=[*order.events, _event(p.OrderEventKind.cancelled, waiter, tablet, later)],
    )  # fmt: skip
    answer = rig.push(tablet, orders=[cancelled])

    assert p.SyncFlag.permission_missing in answer.results[0].flags
    assert found(rig, order.id) == before  # still paid, at its full total
    assert gap(rig, order.id) == "held: permission_missing"


def test_merging_away_a_paid_order_keeps_its_ticket(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY + dt.timedelta(days=2)), 2800)
    rig.push(tablet, orders=[order])
    before = found(rig, order.id)

    merged = edited(order, merged_into_order_id=uuid4())  # no permission, no event, no flag
    rig.push(tablet, orders=[merged])

    assert found(rig, order.id) == before
    assert gap(rig, order.id) == "held: merged_into"


def test_an_unproven_new_order_has_no_facts_until_a_manager_clears_it(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY + dt.timedelta(days=3)), 2800, 4500)
    rig.prove = False  # no PIN session stands behind the cashier's work
    answer = rig.push(tablet, orders=[order])
    rig.prove = True

    assert p.SyncFlag.identity_unverified in answer.results[0].flags
    assert ticket(rig, order.id) is None
    assert gap(rig, order.id) == "held: identity_unverified"

    # only an owner, admin or manager of the order's location clears it
    assert sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, user_id=IVAN).code == (
        "forbidden"
    )
    stranger = sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, user_id=uuid4())
    assert stranger.code == "not_found"
    assert ticket(rig, order.id) is None

    done = sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, user_id=LUPITA)
    assert done.code == "cleared"
    assert done.reprojection is not None and done.reprojection.held == {}
    got = found(rig, order.id)
    assert (got["status"], got["total"]) == ("paid", 7300)
    assert gap(rig, order.id) is None
    rows = audited(rig, "pos_sales.hold_cleared", order.id)
    assert len(rows) == 1
    actor, kind, was, now = rows[0]
    assert (actor, kind) == (LUPITA, "user")
    assert was["reason"] == "held: identity_unverified"
    assert now["flags"] == ["identity_unverified"]
    assert [x[3]["reason"] for x in audited(rig, "pos_sales.hold_refused", order.id)] == [
        "location"
    ]  # Iván's try is on the record too

    # nothing is held any more
    again = sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, user_id=LUPITA)
    assert (again.code, again.reprojection) == ("not_held", None)


def test_a_cleared_order_is_held_again_by_its_next_flagged_change(rig: Rig) -> None:
    tablet = rig.device()
    cashier, waiter = rig.person("cashier"), rig.person("waiter")
    order = paid_order(rig, tablet, cashier, on(DAY + dt.timedelta(days=4)), 2800)
    rig.push(tablet, orders=[order])
    later = on(DAY + dt.timedelta(days=4), 18)
    reopened = edited(
        order, status=p.OrderStatus.open, reopen_count=1,
        events=[*order.events, _event(p.OrderEventKind.reopened, waiter, tablet, later)],
    )  # fmt: skip
    rig.push(tablet, orders=[reopened])
    assert gap(rig, order.id) == "held: permission_missing"

    # the owner approves the reopen: the order is open, so its ticket goes
    assert sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, user_id=OWNER).code == (
        "cleared"
    )
    assert ticket(rig, order.id) is None and gap(rig, order.id) is None

    # closed again by the waiter, who may not take payments: a new flagged change, held again
    pay = order.payments[0].model_copy(update={"id": uuid4(), "created_by": waiter})
    closed = edited(
        reopened, payments=[*reopened.payments, pay], status=p.OrderStatus.closed,
        closed_at=on(DAY + dt.timedelta(days=4), 19),
    )  # fmt: skip
    rig.push(tablet, orders=[closed])
    assert ticket(rig, order.id) is None  # the last clean (approved) version had none
    assert gap(rig, order.id) == "held: permission_missing"


def test_clearing_a_payment_reversed_after_the_close_keeps_the_sale_without_its_money(
    rig: Rig,
) -> None:
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    day = DAY + dt.timedelta(days=5)
    order = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    rig.push(tablet, orders=[order])
    reversal = p.PaymentReversal(at=on(day, 23), by=manager, reason_code="cobro_doble")
    paid = order.payments[0]
    rig.push(
        tablet, orders=[edited(order, payments=[paid.model_copy(update={"reversal": reversal})])]
    )
    assert gap(rig, order.id) == "held: sync_conflict"

    assert sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, user_id=LUPITA).code == (
        "cleared"
    )

    got = found(rig, order.id)
    assert (got["status"], got["total"], got["tip"]) == ("paid", 7300, 0)
    assert got["payments"] == []
    assert sorted(x["net"] for x in got["lines"]) == [2800, 4500]  # the items still sold
    assert gap(rig, order.id) == "payments_differ"  # and the reconcile still asks for a look
