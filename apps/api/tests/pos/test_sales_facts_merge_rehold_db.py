"""TM-317 (#317, ERMO 2026-12-10, "Only if money changes"): a merged-away order a manager cleared
is held again only when what is owed changes.

A later change that leaves the order's money as the person cleared it (a table move, a note)
keeps the clearance: the facts are written as before and nobody is asked again, and the audit log
says the clearance carried over. A change of a dish, a quantity, a price, a discount, a void, a
payment or a tip (tips: proposed) holds it again as before. test_sales_facts_merge_clear_db.py
has where the lines go once cleared (#318).
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from merge_rig import reopened
from push_rig import Rig
from sales_rig import (
    LUPITA,
    admin,
    audited,
    day_sales,
    edited,
    found,
    gap,
    held_seq,
    on,
    paid_order,
)

from mermia_api.pos import sales_approvals, sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 5, 10)


def _merged(order: p.Order, into: UUID, device: UUID, by: UUID) -> p.Order:
    """`order` merged into `into` by `device`, its lines left as they were (not voided)."""
    when = order.opened_at + dt.timedelta(minutes=40)
    event = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.merged_out, at=when, by=by, device_id=device
    )
    return edited(order, merged_into_order_id=into, events=[*order.events, event])


def _clear(rig: Rig, order_id: UUID) -> None:
    seq = held_seq(rig, order_id)
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order_id, change_seq=seq, user_id=LUPITA
    )
    assert done.code == "cleared"


def _facts(rig: Rig, order_id: UUID) -> tuple[object, ...]:
    """(total, live lines, payments, reconcile reason) of the order's ticket."""
    got = found(rig, order_id)
    live = [x for x in got["lines"] if not x["is_void"]]
    return got["total"], len(live), [y["amount"] for y in got["payments"]], gap(rig, order_id)


def _cleared_merge(rig: Rig, day: dt.date) -> tuple[UUID, UUID, p.Order]:
    """Mesa 4 (A, paid 7300) merged into mesa 6 (B) and cleared by Lupe: A's lines count in B.
    Returns (device, cashier, A as its tablet now has it)."""
    one = rig.device()
    cashier = rig.person("cashier")
    a = paid_order(rig, one, cashier, on(day), 2800, 4500)
    b = paid_order(rig, one, cashier, on(day, 15), 2800, 4500)
    rig.push(one, orders=[a, b])
    a = _merged(a, b.id, one, cashier)
    rig.push(one, orders=[a])
    assert gap(rig, a.id) == "held: merged_into"
    _clear(rig, a.id)
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")
    assert day_sales(rig, day) == ("ticket", 7300, 1)
    return one, cashier, a


def test_a_table_move_or_a_note_keeps_a_cleared_merge_cleared(rig: Rig) -> None:
    one, _, a = _cleared_merge(rig, DAY)

    at = on(DAY, 20)  # 8:15 pm: the waiter moves it to another table
    moved = edited(a, table_label="Mesa 9", changed_at=p.OrderChangedAt(table=at), updated_at=at)
    rig.push(one, orders=[moved])
    stored = rig.stored(a.id)
    assert stored is not None and stored.table_label == "Mesa 9"
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")  # still cleared, not held
    assert found(rig, a.id)["table_label"] == "Mesa 9"
    assert day_sales(rig, DAY) == ("ticket", 7300, 1)

    at += dt.timedelta(minutes=2)  # and writes a note
    noted = edited(
        moved,
        note="cliente frecuente",
        changed_at=p.OrderChangedAt(table=moved.changed_at.table, note=at),
        updated_at=at,
    )
    rig.push(one, orders=[noted])
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")
    assert day_sales(rig, DAY) == ("ticket", 7300, 1)

    carried = audited(rig, "pos_sales.hold_carried", a.id)
    assert [(who, kind) for who, kind, _, _ in carried] == [(None, "system"), (None, "system")]
    before, after = carried[0][2], carried[0][3]
    assert after["change_seq"] > before["change_seq"]
    assert after["cleared_by"] == str(LUPITA)

    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)  # the hourly job agrees
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")


def test_a_discount_holds_a_cleared_merge_again(rig: Rig) -> None:
    day = DAY + dt.timedelta(days=1)
    one, _, a = _cleared_merge(rig, day)
    manager = rig.person("manager")

    at = on(day, 20)  # 8:20 pm: a discount on the cleared bill
    off = p.Discount(
        kind=p.DiscountKind.amount, amount=1000, reason_code="cortesia", at=at, by=manager
    )
    rig.push(
        one,
        orders=[edited(a, discount=off, changed_at=p.OrderChangedAt(discount=at), updated_at=at)],
    )
    assert (gap(rig, a.id) or "").startswith("held: ")
    assert _facts(rig, a.id)[:3] == (0, 0, [7300])  # the facts keep the cleared version
    assert day_sales(rig, day) == ("ticket", 7300, 1)
    assert audited(rig, "pos_sales.hold_carried", a.id) == []


def test_a_tip_change_alone_holds_a_cleared_merge_again(rig: Rig) -> None:
    """A tip counts as money (proposed: the decision left tips open). The order raises no flag
    of its own here, so only the money check holds it."""
    day = DAY + dt.timedelta(days=2)
    _, _, a = _cleared_merge(rig, day)

    admin(
        rig,
        "update public.pos_order set tip = tip + 3000 where tenant_id = %s and id = %s",
        rig.tenant,
        a.id,
    )
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    assert _facts(rig, a.id) == (0, 0, [7300], "held: merged_into")
    assert day_sales(rig, day) == ("ticket", 7300, 1)

    # back to what the person cleared: what they approved, so cleared again with no new look
    admin(
        rig,
        "update public.pos_order set tip = tip - 3000 where tenant_id = %s and id = %s",
        rig.tenant,
        a.id,
    )
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")

    admin(
        rig,
        "update public.pos_order set tip = tip + 3000 where tenant_id = %s and id = %s",
        rig.tenant,
        a.id,
    )
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    assert gap(rig, a.id) == "held: merged_into"
    _clear(rig, a.id)  # the person looks again: cleared at the new amount
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")


def test_a_dish_added_and_paid_holds_a_cleared_merge_again(rig: Rig) -> None:
    """A dish added with a payment that covers it: the order still adds up and raises no flag of
    its own, so only the money check holds it."""
    day = DAY + dt.timedelta(days=4)
    one, cashier, a = _cleared_merge(rig, day)

    at = on(day, 20)
    check = a.checks[0].id
    dish = rig.line(one, check, cashier, price=1000).model_copy(update={"created_at": at})
    pay = a.payments[0].model_copy(
        update={"id": uuid4(), "amount": 1000, "tip": 0, "created_at": at + dt.timedelta(minutes=1)}
    )
    rig.push(
        one, orders=[edited(a, lines=[*a.lines, dish], payments=[*a.payments, pay], updated_at=at)]
    )
    stored = rig.stored(a.id)
    assert stored is not None and len(stored.lines) == 3 and stored.totals.due == 0
    assert gap(rig, a.id) == "held: merged_into"
    assert _facts(rig, a.id)[:3] == (0, 0, [7300])  # the facts keep the cleared version
    assert day_sales(rig, day) == ("ticket", 7300, 1)


def test_a_table_move_after_the_target_stops_counting_is_held_again(rig: Rig) -> None:
    """The money is as cleared, but the order the lines went into was reopened: TM-318's check
    still holds it for a person, carried clearance or not."""
    day = DAY + dt.timedelta(days=5)
    one, _, a = _cleared_merge(rig, day)
    b_id = a.merged_into_order_id
    assert b_id is not None
    b = rig.stored(b_id)
    assert b is not None
    manager = rig.person("manager")
    rig.push(one, orders=[reopened(b, manager, one, on(day, 19), status=p.OrderStatus.open)])
    assert gap(rig, a.id) == "held: merged_into"  # in B's push (#457)

    at = on(day, 21)
    rig.push(
        one,
        orders=[
            edited(a, table_label="Mesa 9", changed_at=p.OrderChangedAt(table=at), updated_at=at)
        ],
    )
    assert _facts(rig, a.id) == (0, 0, [7300], "held: merged_into")


def test_the_target_reopened_and_closed_again_lifts_the_hold_on_the_next_re_project(
    rig: Rig,
) -> None:
    """TM-457: a change of B that keeps it counted (a table move) leaves A cleared. B reopened
    holds A in that push; once B counts again, where the person sent the lines is right again,
    so the next re-project of A (the hourly job lists it) lifts the hold with no new look and
    nothing moves: the facts were kept as cleared."""
    day = DAY + dt.timedelta(days=6)
    one, _, a = _cleared_merge(rig, day)
    assert a.merged_into_order_id is not None
    b = rig.stored(a.merged_into_order_id)
    assert b is not None
    at = on(day, 20)
    b = edited(b, table_label="Terraza", changed_at=p.OrderChangedAt(table=at), updated_at=at)
    rig.push(one, orders=[b])
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")  # B still counts: A as cleared

    manager = rig.person("manager")
    rig.push(one, orders=[reopened(b, manager, one, on(day, 21), status=p.OrderStatus.open)])
    assert gap(rig, a.id) == "held: merged_into"
    again = rig.stored(b.id)
    assert again is not None
    closed = on(day, 22)
    rig.push(
        one,
        orders=[edited(again, status=p.OrderStatus.closed, closed_at=closed, updated_at=closed)],
    )
    assert gap(rig, b.id) is None
    assert gap(rig, a.id) == "held: merged_into"  # listed until A is re-projected
    sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    assert _facts(rig, a.id) == (0, 0, [7300], "merged_away")
    assert day_sales(rig, day) == ("ticket", 7300, 1)


def test_a_seen_cleared_merge_stays_seen_after_a_table_move(rig: Rig) -> None:
    """#460 for a cleared merge whose lines went into B: marked as seen, a table move keeps it
    off the list (a money change holds it again, as #317: the tests above)."""
    day = DAY + dt.timedelta(days=7)
    one, _, a = _cleared_merge(rig, day)
    done = sales_approvals.acknowledge(
        rig.conn, rig.tenant, a.id, change_seq=held_seq(rig, a.id), user_id=LUPITA
    )
    assert done.code == "acknowledged"
    assert gap(rig, a.id) is None

    at = on(day, 20)
    rig.push(
        one,
        orders=[
            edited(a, table_label="Mesa 9", changed_at=p.OrderChangedAt(table=at), updated_at=at)
        ],
    )
    assert gap(rig, a.id) is None  # still seen
    assert len(audited(rig, "pos_sales.gap_ack_carried", a.id)) == 1
    assert day_sales(rig, day) == ("ticket", 7300, 1)


def test_a_cleared_merge_that_kept_its_lines_stays_cleared_after_a_table_move(rig: Rig) -> None:
    """Merged into another location's order: the clearance keeps the sale here (round 3 R3-1),
    and a table move keeps the clearance."""
    day = DAY + dt.timedelta(days=3)
    here, elsewhere = rig.device(), rig.device(rig.there)
    cashier = rig.person("cashier")
    order = paid_order(rig, here, cashier, on(day), 2800, 4500)
    rig.push(here, orders=[order])
    other = edited(paid_order(rig, elsewhere, cashier, on(day), 2800, 4500), location_id=rig.there)
    rig.push(elsewhere, orders=[other])
    order = _merged(order, other.id, here, cashier)
    rig.push(here, orders=[order])
    _clear(rig, order.id)
    assert _facts(rig, order.id) == (7300, 2, [7300], None)

    at = on(day, 20)
    rig.push(
        here,
        orders=[
            edited(order, table_label="Barra", changed_at=p.OrderChangedAt(table=at), updated_at=at)
        ],
    )
    assert _facts(rig, order.id) == (7300, 2, [7300], None)
    assert day_sales(rig, day) == ("ticket", 7300, 1)
