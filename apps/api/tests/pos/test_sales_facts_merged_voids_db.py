"""TM-333: merging away an order that already has its facts never takes its voids with it.

A manager voids the lines of a paid order and reverses the payment: the order is whole again and
its ticket keeps the voided lines (`is_void`), which is what records the voids. Merging that
emptied order into another (`merged_into_order_id`) used to remove the ticket, voids and all, and
the reconcile did not list it (security r2 N10, found in the final review of #332). Now an order
merged away with no live line or payment keeps a ticket when it was closed or cancelled before
the merge (its own `closed_at` or `cancelled_at` against its `merged_out` event, however many
pushes it took): projected as it stands (no live sale, so nothing counts twice with the order the
lines went into), with every voided line, and the reconcile lists it as `merged_away`. An order
merged away while open (the normal merge of two tables, closed later or not) has no facts and is
not flagged, held or listed.
"""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import day_sales, edited, found, gap, on, paid_order, ticket

from mermia_api.pos import sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 4, 20)
HOLDING = {p.SyncFlag.permission_missing, p.SyncFlag.sync_conflict, p.SyncFlag.identity_unverified}
"""The flags that hold an order's facts (`clock_skew` is the rig's fixed `sent_at`, not a hold)."""


def _holds(answer: Any) -> list[set[p.SyncFlag]]:
    return [HOLDING & set(r.flags) for r in answer.results]


def _void(line: p.OrderLine, by: UUID, when: dt.datetime, reason: str) -> p.OrderLine:
    v = p.LineVoid(at=when, by=by, reason_code=reason, was_prepared=False)
    return line.model_copy(update={"void": v})


def _reversed(pay: p.Payment, by: UUID, when: dt.datetime) -> p.Payment:
    rev = p.PaymentReversal(at=when, by=by, reason_code="cobro_doble")
    return pay.model_copy(update={"reversal": rev})


def _merged(
    order: p.Order, into: UUID, by: UUID, device: UUID, when: dt.datetime, **update: Any
) -> p.Order:
    out = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.merged_out, at=when, by=by, device_id=device
    )
    return edited(order, merged_into_order_id=into, events=[*order.events, out], **update)


def _cancellations(rig: Rig, day: dt.date) -> tuple[Any, ...]:
    """The day's cancellations as the readers give them: (count, amount, the item detail)."""
    rig.conn.execute("set local role postgres")
    row = rig.conn.execute(
        """select v.cancellations_count, v.cancellations_amount,
                  (select coalesce(jsonb_agg(jsonb_build_array(d.n, d.amount)
                                             order by d.amount), '[]')
                   from app.cancellation_detail(array[%s]::uuid[], %s, %s) d
                   where d.part = 'item')
           from app.v_daily_sales v where v.location_id = %s and v.business_date = %s""",
        (rig.here, day, day, rig.here, day),
    ).fetchone()
    rig.conn.rollback()
    assert row is not None, "the day has no sales"
    return tuple(row)


def _listed(rig: Rig, order_id: UUID) -> list[tuple[str, str]]:
    """The order's rows in the reconcile: (reason, detail)."""
    rows = sales_reproject.gaps(rig.conn, rig.tenant)
    return [(g.reason, g.detail) for g in rows if g.order_id == order_id]


def _voids(got: dict[str, Any]) -> list[tuple[str, int, str]]:
    return sorted(
        (x["external_id"], x["net"], x["void_reason"]) for x in got["lines"] if x["is_void"]
    )


def _all_voided_then_merged(
    rig: Rig, day: dt.date
) -> tuple[p.Order, p.Order, dict[str, Any], tuple[Any, ...]]:
    """A paid order whose every line a manager voids and whose card is reversed (whole again),
    then merged into another paid order of the day. Answers (A merged, B, A's ticket before the
    merge, the day's sales before the merge)."""
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    a = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    b = paid_order(rig, tablet, cashier, on(day, 15), 3100)
    rig.push(tablet, orders=[a, b])
    late = on(day, 18)
    voided = edited(
        a,
        lines=[_void(x, manager, late, "cliente_cambio") for x in a.lines],
        payments=[_reversed(a.payments[0], manager, late)],
    )
    rig.push(tablet, orders=[voided])
    before = found(rig, a.id)
    assert (before["total"], gap(rig, a.id)) == (0, None)  # whole again: no flag, no hold
    sales = day_sales(rig, day)
    assert sales is not None
    merged = _merged(voided, b.id, manager, tablet, on(day, 19))
    answer = rig.push(tablet, orders=[merged])
    assert _holds(answer) == [set()]  # the merge itself holds nothing
    return merged, b, before, sales


def test_void_every_line_then_merge_keeps_the_voids_and_lists_the_order(rig: Rig) -> None:
    a, b, before, sales = _all_voided_then_merged(rig, DAY)

    got = ticket(rig, a.id)
    assert got is not None, "the merge removed the ticket and its voids"
    assert _voids(got) == _voids(before)  # every void stays, at what was voided
    assert {x["voided_by"] for x in got["lines"]} == {x["voided_by"] for x in before["lines"]}
    assert (got["status"], got["total"], got["payments"]) == ("paid", 0, [])
    assert day_sales(rig, DAY) == sales == ("ticket", 3100, 2)  # sales stay right
    assert found(rig, b.id)["total"] == 3100
    assert gap(rig, a.id) == "merged_away"  # the reconcile lists it


def test_partial_void_then_merge_keeps_the_void_and_counts_the_moved_line_once(rig: Rig) -> None:
    """A manager voids the 45.00 line and takes 28.00 in cash: the ticket is 28.00 with the void.
    Then the table is merged: the 28.00 line moves to B (voided on A, rung and paid on B) and A's
    cash is given back. The moved line counts once, in B; A keeps its void."""
    day = DAY + dt.timedelta(days=1)
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    a = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    rig.push(tablet, orders=[a])
    late = on(day, 16)
    cash = a.payments[0].model_copy(
        update={"id": uuid4(), "method": p.PaymentMethod.cash, "amount": 2800, "tip": 0,
                "reference": None, "created_at": late, "created_by": manager}
    )  # fmt: skip
    partial = edited(
        a,
        lines=[a.lines[0], _void(a.lines[1], manager, late, "cliente_cambio")],
        payments=[_reversed(a.payments[0], manager, late), cash],
    )
    rig.push(tablet, orders=[partial])
    assert (found(rig, a.id)["total"], gap(rig, a.id)) == (2800, None)
    cancels = _cancellations(rig, day)

    b = paid_order(rig, tablet, cashier, on(day, 20), 2800)  # A's 28.00 line, rung again on B
    when = on(day, 20)
    merged = _merged(
        partial, b.id, manager, tablet, when,
        lines=[_void(partial.lines[0], manager, when, "unida"), partial.lines[1]],
        payments=[partial.payments[0], _reversed(cash, manager, when)],
    )  # fmt: skip
    answer = rig.push(tablet, orders=[b, merged])
    assert _holds(answer) == [set(), set()]

    got = ticket(rig, a.id)
    assert got is not None, "the merge removed the ticket and its void"
    assert (str(a.lines[1].id), 4500, "cliente_cambio") in _voids(got)  # the real void stays
    assert (got["total"], got["payments"]) == (0, [])  # nothing of A counts as a sale
    assert day_sales(rig, day) == ("ticket", 2800, 2)  # the moved line once, in B
    assert _cancellations(rig, day) == cancels
    assert gap(rig, a.id) == "merged_away"


def test_a_cancelled_order_merged_away_stays_in_the_days_cancellations(rig: Rig) -> None:
    day = DAY + dt.timedelta(days=2)
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    b = paid_order(rig, tablet, cashier, on(day, 15), 3100)  # the day has a sale
    sold = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    open_a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    late = on(day, 16)
    cancelled = edited(
        open_a,
        lines=[_void(x, manager, late, "cliente_cambio") for x in open_a.lines],
        status=p.OrderStatus.cancelled,
        cancelled_at=late,
        events=[*open_a.events, p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.cancelled,
                                             at=late, by=manager, device_id=tablet)],
    )  # fmt: skip
    rig.push(tablet, orders=[b, cancelled])
    cancels = _cancellations(rig, day)
    assert cancels[:2] == (1, 7300)

    rig.push(tablet, orders=[_merged(cancelled, b.id, manager, tablet, on(day, 17))])

    assert _cancellations(rig, day) == cancels  # the cancellation and its voids stay
    assert day_sales(rig, day) == ("ticket", 3100, 1)
    assert gap(rig, cancelled.id) == "merged_away"


def _kept(rig: Rig, order: p.Order, status: str, total: int, by: UUID) -> None:
    """The order's ticket stands with both lines (28.00 and 45.00) voided by `by`, and the
    reconcile lists it as `merged_away` with those voids, in centavos."""
    got = ticket(rig, order.id)
    assert got is not None, "the merge removed the ticket and its voids"
    nets = zip(order.lines, (2800, 4500), strict=True)
    want = sorted((str(x.id), net, "cliente_cambio") for x, net in nets)
    assert _voids(got) == want
    assert {x["voided_by"] for x in got["lines"]} == {str(by)}
    assert (got["status"], got["total"], got["payments"]) == (status, total, [])
    [(reason, detail)] = _listed(rig, order.id)
    assert reason == "merged_away"
    assert "2 voided line(s)" in detail and "worth 7300 centavos" in detail


def test_a_cancel_and_a_merge_in_one_push_keep_the_cancellation(rig: Rig) -> None:
    """Review M1: A is sent to the kitchen, then an offline tablet voids both lines, cancels A and
    merges it into B, and pushes A once. The facts are the ones two pushes give."""
    day = DAY + dt.timedelta(days=5)
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    b = paid_order(rig, tablet, cashier, on(day, 15), 3100)
    sold = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    open_a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    rig.push(tablet, orders=[b, open_a])
    assert (ticket(rig, open_a.id), gap(rig, open_a.id)) == (None, None)

    late = on(day, 16)
    cancelled = edited(
        open_a,
        lines=[_void(x, manager, late, "cliente_cambio") for x in open_a.lines],
        status=p.OrderStatus.cancelled,
        cancelled_at=late,
        events=[*open_a.events, p.OrderEvent(id=uuid4(), kind=p.OrderEventKind.cancelled,
                                             at=late, by=manager, device_id=tablet)],
    )  # fmt: skip
    merged = _merged(cancelled, b.id, manager, tablet, on(day, 17))
    assert _holds(rig.push(tablet, orders=[merged])) == [set()]

    _kept(rig, merged, "cancelled", 7300, manager)
    assert _cancellations(rig, day) == (1, 7300, [[2, 7300]])  # the day's report keeps it
    assert day_sales(rig, day) == ("ticket", 3100, 1)


def test_a_close_a_void_all_and_a_merge_in_one_push_keep_the_voids(rig: Rig) -> None:
    """Review M1, the paid case: A is closed and paid by card, then a manager reverses the card,
    voids both lines and merges A into B, all before the tablet pushes A for the first time."""
    day = DAY + dt.timedelta(days=6)
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    b = paid_order(rig, tablet, cashier, on(day, 15), 3100)
    a = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    late = on(day, 18)
    voided = edited(
        a,
        lines=[_void(x, manager, late, "cliente_cambio") for x in a.lines],
        payments=[_reversed(a.payments[0], manager, late)],
    )
    merged = _merged(voided, b.id, manager, tablet, on(day, 19))
    assert _holds(rig.push(tablet, orders=[b, merged])) == [set(), set()]

    _kept(rig, merged, "paid", 0, manager)
    assert day_sales(rig, day) == ("ticket", 3100, 2)  # A counts no sale
    assert _cancellations(rig, day) == (0, 0, [])  # a paid ticket's voids are no cancellation


def test_a_normal_merge_of_two_open_orders_is_not_flagged_or_held(rig: Rig) -> None:
    """Table A is merged into table B while both are open: A's lines are rung on B and voided on
    A. A never had facts, so nothing is flagged, held or listed; B counts the lines once. When a
    second tablet later closes the emptied A, it still has none."""
    day = DAY + dt.timedelta(days=3)
    one, two = rig.device(), rig.device()
    cashier = rig.person("cashier")
    sold = paid_order(rig, one, cashier, on(day), 2800, 4500)
    a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    b = paid_order(rig, one, cashier, on(day, 15), 2800, 4500)
    b_open = edited(b, payments=[], status=p.OrderStatus.open, closed_at=None)
    rig.push(one, orders=[a, b_open])

    when = on(day, 15) + dt.timedelta(minutes=5)
    merged = _merged(
        a, b.id, cashier, one, when, lines=[_void(x, cashier, when, "unida") for x in a.lines]
    )
    answer = rig.push(one, orders=[merged, b])
    assert _holds(answer) == [set(), set()]
    assert (ticket(rig, a.id), gap(rig, a.id)) == (None, None)
    assert day_sales(rig, day) == ("ticket", 7300, 1)

    closed = edited(merged, status=p.OrderStatus.closed, closed_at=when + dt.timedelta(minutes=1))
    rig.push(two, orders=[closed])
    assert (ticket(rig, a.id), gap(rig, a.id)) == (None, None)
    assert day_sales(rig, day) == ("ticket", 7300, 1)


def test_a_merge_then_a_close_in_one_push_still_gives_no_facts(rig: Rig) -> None:
    """The normal merge, its close and B's payment all reach the server in one push: A was merged
    while open, so it has no facts, and B counts the lines once."""
    day = DAY + dt.timedelta(days=7)
    tablet, cashier = rig.device(), rig.person("cashier")
    sold = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    a = edited(sold, payments=[], status=p.OrderStatus.open, closed_at=None)
    b = paid_order(rig, tablet, cashier, on(day, 15), 2800, 4500)
    when = on(day, 15) + dt.timedelta(minutes=5)
    merged = _merged(
        a, b.id, cashier, tablet, when, lines=[_void(x, cashier, when, "unida") for x in a.lines]
    )
    closed = edited(merged, status=p.OrderStatus.closed, closed_at=when + dt.timedelta(minutes=1))
    assert _holds(rig.push(tablet, orders=[closed, b])) == [set(), set()]
    assert (ticket(rig, a.id), _listed(rig, a.id)) == (None, [])
    assert day_sales(rig, day) == ("ticket", 7300, 1)


def test_a_re_push_and_a_re_project_of_the_merged_order_change_nothing(rig: Rig) -> None:
    day = DAY + dt.timedelta(days=4)
    a, _, _, _ = _all_voided_then_merged(rig, day)
    got = found(rig, a.id)
    seen = [(g.order_id, g.reason, g.detail) for g in sales_reproject.gaps(rig.conn, rig.tenant)
            if g.order_id == a.id]  # fmt: skip
    assert [r.outcome.value for r in rig.push(rig.device(), orders=[a]).results] == ["unchanged"]

    done = sales_reproject.reproject(rig.conn, rig.tenant, order_id=a.id)
    assert done.held == {a.id: "merged_away"}
    assert found(rig, a.id) == got  # same rows, same updated_at: nothing was written
    again = [(g.order_id, g.reason, g.detail) for g in sales_reproject.gaps(rig.conn, rig.tenant)
             if g.order_id == a.id]  # fmt: skip
    assert again == seen and len(seen) == 1
