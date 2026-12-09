"""TM-291 round 4 (skeptic N1): an order merged into another while a second tablet closes it and
takes a payment.

Tablet 1 merges open order A into B (A's lines are rung again on B). Tablet 2, offline, closes A
and charges payment P. The hold keeps A's last clean facts, like every other hold (round 5):

- merge first: A never had facts, so B alone counts while the merge-away is held;
- close first: A's paid ticket stays, so A's lines count in A and in B while held (the accepted
  cost, a double count) and the reconcile lists A as `held: merged_into` with P in the detail;
- clearing the hold projects A with its payments: P never drops out. Lines the merge did not void
  count once, in B (#318), so the day counts 7300, not 14,600.
"""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import LUPITA, day_sales, edited, found, gap, held_seq, on, paid_order, ticket

from mermia_api.pos import sales_approvals
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 4, 1)


def _detail(rig: Rig, order_id: UUID) -> str:
    rig.conn.execute("set local role service_role")
    row = rig.conn.execute(
        "select detail from app.pos_sales_gaps(%s) where order_id = %s", (rig.tenant, order_id)
    ).fetchone()
    rig.conn.rollback()
    assert row is not None
    return str(row[0])


def _merged_away(
    rig: Rig, day: dt.date, *, void_lines: bool, merge_first: bool
) -> tuple[p.Order, p.Order]:
    """Push A's open base from tablet 2, then the merge (tablet 1) and the close with P (tablet
    2) in the arrival order asked. Answers (A as tablet 2 closed it, B)."""
    one, two = rig.device(), rig.device()
    cashier = rig.person("cashier")
    closed = paid_order(rig, two, cashier, on(day), 2800, 4500)
    base = edited(closed, payments=[], status=p.OrderStatus.open, closed_at=None)
    rig.push(two, orders=[base])

    target = paid_order(rig, one, cashier, on(day, 15), 2800, 4500)  # A's lines, rung on B
    when = on(day, 14) + dt.timedelta(minutes=10)
    moved = [
        x.model_copy(
            update={
                "void": p.LineVoid(at=when, by=cashier, reason_code="unida", was_prepared=False)
            }
        )
        for x in base.lines
    ]
    merge = edited(
        base,
        merged_into_order_id=target.id,
        lines=moved if void_lines else base.lines,
        events=[
            *base.events,
            p.OrderEvent(
                id=uuid4(), kind=p.OrderEventKind.merged_out, at=when, by=cashier, device_id=one
            ),
        ],
    )
    pushes = [(one, [target, merge]), (two, [closed])]
    for device, orders in pushes if merge_first else reversed(pushes):
        rig.push(device, orders=orders)
    return closed, target


def _outcome(rig: Rig, a: p.Order, b: p.Order, day: dt.date) -> dict[str, Any]:
    paid = a.payments[0].amount
    detail = _detail(rig, a.id)
    return {
        "a_ticket": ticket(rig, a.id),
        "a_gap": gap(rig, a.id),
        "payment_in_detail": f"{paid}" in detail and str(b.id) in detail,
        "b_total": found(rig, b.id)["total"],
        "day": day_sales(rig, day),
    }


@pytest.mark.parametrize("merge_first", [True, False], ids=["merge-first", "close-first"])
def test_a_merge_away_and_a_payment_end_held_and_clear_to_the_same_facts(
    rig: Rig, merge_first: bool
) -> None:
    day = DAY + dt.timedelta(days=0 if merge_first else 1)
    a, b = _merged_away(rig, day, void_lines=False, merge_first=merge_first)

    out = _outcome(rig, a, b, day)
    assert out["a_gap"] == "held: merged_into"  # the reconcile shows it held either way
    assert out["payment_in_detail"] is True  # P stays visible, with the order it went into
    assert out["b_total"] == 7300
    if merge_first:
        assert out["a_ticket"] is None  # A never had facts
        assert out["day"] == ("ticket", 7300, 1)  # B alone
    else:
        assert out["a_ticket"] is not None  # A's paid ticket stands while held
        assert out["day"] == ("ticket", 14600, 2)  # accepted cost: counted in A and in B

    # a manager clears it (#318): A's lines, not voided by the merge, count once, in B; A keeps
    # P and asks for a look, as when the merge voided them (the test below)
    seq = held_seq(rig, a.id)
    done = sales_approvals.clear_hold(rig.conn, rig.tenant, a.id, change_seq=seq, user_id=LUPITA)
    assert done.code == "cleared"
    got = found(rig, a.id)
    assert (got["status"], got["total"], got["tax"], got["subtotal"]) == ("paid", 0, 0, 0)
    assert [x for x in got["lines"] if not x["is_void"]] == []  # its lines are B's
    assert [y["amount"] for y in got["payments"]] == [a.payments[0].amount]  # P never drops out
    assert gap(rig, a.id) == "payments_differ"
    assert "count there" in _detail(rig, a.id) and str(b.id) in _detail(rig, a.id)
    assert found(rig, b.id)["total"] == 7300
    assert day_sales(rig, day) == ("ticket", 7300, 2)  # 7300 once, not 14,600


def test_clearing_a_merge_into_another_locations_order_keeps_the_sale(rig: Rig) -> None:
    """#318 leaves a cleared order's lines out only when the order it names is stored at its own
    location: one at another location holds none of them, so the sale stays (round 3 R3-1)."""
    day = DAY + dt.timedelta(days=4)
    here, elsewhere = rig.device(), rig.device(rig.there)
    cashier = rig.person("cashier")
    order = paid_order(rig, here, cashier, on(day), 2800, 4500)
    rig.push(here, orders=[order])
    other = edited(paid_order(rig, elsewhere, cashier, on(day), 2800, 4500), location_id=rig.there)
    rig.push(elsewhere, orders=[other])
    assert rig.stored(other.id) is not None  # the order it names exists, at the other location

    rig.push(here, orders=[edited(order, merged_into_order_id=other.id)])
    assert gap(rig, order.id) == "held: merged_into"
    seq = held_seq(rig, order.id)
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order.id, change_seq=seq, user_id=LUPITA
    )
    assert done.code == "cleared"
    got = found(rig, order.id)
    assert (got["status"], got["total"]) == ("paid", 7300)  # its lines still count here
    assert gap(rig, order.id) is None
    assert day_sales(rig, day) == ("ticket", 7300, 1)


@pytest.mark.parametrize("merge_first", [True, False], ids=["merge-first", "close-first"])
def test_clearing_a_merge_away_whose_lines_left_keeps_the_payment(
    rig: Rig, merge_first: bool
) -> None:
    """The merge took A's lines away (voided on A), and tablet 2 still charged P: A is overpaid
    (`sync_conflict`) and merged away. Cleared, A keeps P and asks for a look."""
    day = DAY + dt.timedelta(days=2 if merge_first else 3)
    a, b = _merged_away(rig, day, void_lines=True, merge_first=merge_first)

    assert gap(rig, a.id) == "held: sync_conflict"
    assert f"{a.payments[0].amount}" in _detail(rig, a.id)
    if merge_first:
        assert ticket(rig, a.id) is None  # A never had facts
        assert day_sales(rig, day) == ("ticket", 7300, 1)
    else:  # round 5: the hold keeps A's paid ticket; its lines also count in B until cleared
        assert ticket(rig, a.id) is not None
        assert day_sales(rig, day) == ("ticket", 14600, 2)

    seq = held_seq(rig, a.id)
    done = sales_approvals.clear_hold(rig.conn, rig.tenant, a.id, change_seq=seq, user_id=LUPITA)
    assert done.code == "cleared"
    got = found(rig, a.id)
    assert (got["status"], got["total"]) == ("paid", 0)  # its lines are B's now
    assert [y["amount"] for y in got["payments"]] == [a.payments[0].amount]  # P stays
    assert gap(rig, a.id) == "payments_differ"
    assert found(rig, b.id)["total"] == 7300
    assert day_sales(rig, day) == ("ticket", 7300, 2)
