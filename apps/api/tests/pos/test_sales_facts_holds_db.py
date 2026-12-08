"""TM-291 round 3 (ERMO, 2026-12-07, decision 1): a flagged change holds the sales facts clean.

A change that leaves its order flagged `permission_missing`, `sync_conflict` or
`identity_unverified` (a reopen or a cancel after payment without the permission, a closed order
that owes money, work no PIN proves) never changes the sales facts: they keep the order's last
clean version, or none for a new order. A merge-away of an order that still has live lines or
payments is held with no facts at all (its lines may sit in the order it went into; round 4,
test_sales_facts_merge_db.py). The reconcile lists the order as `held: <flag>` with its
`change_seq`. An owner, admin or manager of the order's location clears the hold
(`sales_approvals.clear_hold`, audit-logged) for the `change_seq` they reviewed, which approves
the order as it stands and re-projects it; a later flagged change is held again.
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import (
    IVAN,
    LUPITA,
    OWNER,
    audited,
    day_sales,
    edited,
    found,
    gap,
    held_seq,
    on,
    paid_order,
    ticket,
)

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


def test_merging_away_a_paid_order_keeps_its_sale_and_lists_it_held(rig: Rig) -> None:
    """Like every other hold, the order keeps its last clean facts (round 5): a tablet cannot take
    a paid sale out of the reports by setting merged_into. The reconcile lists it as held."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY + dt.timedelta(days=2)), 2800)
    rig.push(tablet, orders=[order])
    before = found(rig, order.id)

    merged = edited(order, merged_into_order_id=uuid4())  # no permission, no event, no flag
    rig.push(tablet, orders=[merged])

    assert found(rig, order.id) == before  # the paid sale stays in the facts
    assert gap(rig, order.id) == "held: merged_into"  # and the reconcile shows it held
    seq = held_seq(rig, order.id)
    done = sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, change_seq=seq, user_id=OWNER)
    assert done.code == "cleared"
    got = found(rig, order.id)
    assert (got["status"], got["total"]) == (before["status"], before["total"])
    assert [y["amount"] for y in got["payments"]] == [y["amount"] for y in before["payments"]]


def test_a_merge_into_a_nonexistent_order_never_removes_a_paid_sale(rig: Rig) -> None:
    """Round 3 R3-1: a tablet with a valid PIN sets merged_into on a paid order, even to an order
    that does not exist. The sale stays in the day's sales."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    day = DAY + dt.timedelta(days=5)
    order = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    rig.push(tablet, orders=[order])
    assert day_sales(rig, day) == ("ticket", 7300, 1)

    rig.push(tablet, orders=[edited(order, merged_into_order_id=uuid4())])

    assert ticket(rig, order.id) is not None
    assert day_sales(rig, day) == ("ticket", 7300, 1)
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
    seq = held_seq(rig, order.id)
    clear = sales_approvals.clear_hold
    assert clear(rig.conn, rig.tenant, order.id, change_seq=seq, user_id=IVAN).code == "forbidden"
    stranger = clear(rig.conn, rig.tenant, order.id, change_seq=seq, user_id=uuid4())
    assert stranger.code == "not_found"
    assert ticket(rig, order.id) is None

    done = clear(rig.conn, rig.tenant, order.id, change_seq=seq, user_id=LUPITA)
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
    assert was["ticket"] is None  # what it counted for before: nothing
    assert now["flags"] == ["identity_unverified"]
    assert now["order"] == {"status": "closed", "total": 7300, "paid": 7300}  # and now
    assert [x[3]["reason"] for x in audited(rig, "pos_sales.hold_refused", order.id)] == [
        "location"
    ]  # Iván's try is on the record too

    # nothing is held any more
    again = clear(rig.conn, rig.tenant, order.id, change_seq=seq, user_id=LUPITA)
    assert (again.code, again.reprojection) == ("not_held", None)


def test_a_clearance_of_a_version_the_manager_never_saw_changes_nothing(rig: Rig) -> None:
    """Security N1: the manager reviewed a harmless hold; before the click, a waiter cancels the
    paid order. The click names the version reviewed, so it answers `changed`."""
    tablet = rig.device()
    cashier, waiter = rig.person("cashier"), rig.person("waiter")
    day = DAY + dt.timedelta(days=6)
    order = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    rig.prove = False  # held: identity_unverified, which a manager may well clear
    rig.push(tablet, orders=[order])
    rig.prove = True
    reviewed = held_seq(rig, order.id)

    cancelled = edited(
        order, status=p.OrderStatus.cancelled, cancelled_at=on(day, 20),
        events=[*order.events, _event(p.OrderEventKind.cancelled, waiter, tablet, on(day, 20))],
    )  # fmt: skip
    rig.push(tablet, orders=[cancelled])
    assert gap(rig, order.id) == "held: permission_missing"

    stale = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order.id, change_seq=reviewed, user_id=LUPITA
    )
    assert (stale.code, stale.reprojection) == ("changed", None)
    assert ticket(rig, order.id) is None
    assert gap(rig, order.id) == "held: permission_missing"
    assert audited(rig, "pos_sales.hold_cleared", order.id) == []
    assert (
        rig.count("select count(*) from public.pos_sales_hold_clear where order_id = %s", order.id)
        == 0
    )

    # what the manager now sees can be cleared
    now = held_seq(rig, order.id)
    assert now > reviewed
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order.id, change_seq=now, user_id=LUPITA
    )
    assert done.code == "cleared"
    assert gap(rig, order.id) is None  # approved as it stands (closed wins in the merge)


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
    seq = held_seq(rig, order.id)
    done = sales_approvals.clear_hold(rig.conn, rig.tenant, order.id, change_seq=seq, user_id=OWNER)
    assert done.code == "cleared"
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

    seq = held_seq(rig, order.id)
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order.id, change_seq=seq, user_id=LUPITA
    )
    assert done.code == "cleared"

    got = found(rig, order.id)
    assert (got["status"], got["total"], got["tip"]) == ("paid", 7300, 0)
    assert got["payments"] == []
    assert sorted(x["net"] for x in got["lines"]) == [2800, 4500]  # the items still sold
    assert gap(rig, order.id) == "payments_differ"  # and the reconcile still asks for a look
