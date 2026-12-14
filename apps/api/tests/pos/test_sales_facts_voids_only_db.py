"""TM-337: a 0-total paid ticket kept only for its voids counts as no ticket.

An order paid, then emptied (every line voided, the card reversed) and merged away keeps a paid
ticket with total 0 so its voids stay in the facts (TM-333). It is marked `voids_only`, and the
readers that count paid tickets leave it out: the day's ticket count, its guests and the average
ticket (`app.v_daily_sales`, `app.metric_value`), and the staff, channel, hour and payment
breakdowns (`app.paid_tickets`). Net sales were already right. A fully voided paid order that was
never merged away is not marked: it counts as a ticket, as before.
"""

import datetime as dt
from typing import Any
from uuid import UUID

import pytest
from merge_rig import cancellations, merged, reopened, reversed_, void
from push_rig import Rig
from sales_rig import LUPITA, day_sales, edited, found, gap, held_seq, on, paid_order

from mermia_api.pos import sales_approvals
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 6, 20)


def _read(rig: Rig, sql: str, *args: object) -> list[tuple[Any, ...]]:
    """A reader's rows for the rig's location, as postgres (the readers without a person's RLS)."""
    rig.conn.execute("set local role postgres")
    rows = rig.conn.execute(sql, args).fetchall()
    rig.conn.rollback()
    return [tuple(r) for r in rows]


def _figures(rig: Rig, day: dt.date) -> dict[str, Any]:
    """What the day's readers count: tickets, guests, average ticket, and the breakdowns."""
    locs = [rig.here]
    got: dict[str, Any] = {}
    for metric in ("net_sales", "tickets", "guests", "avg_ticket"):
        [(value,)] = _read(rig, "select app.metric_value(%s, %s, %s, %s)", metric, locs, day, day)
        got[metric] = None if value is None else int(value)
    [(guests,)] = _read(
        rig,
        "select guests from app.v_daily_sales where location_id = %s and business_date = %s",
        rig.here,
        day,
    )
    got["day_guests"] = guests
    for dim in ("staff", "channel", "hour", "payment_method"):
        got[dim] = sorted(
            _read(
                rig,
                "select key, net_sales, tickets from app.breakdown_rows(%s, %s, %s, %s)",
                dim,
                locs,
                day,
                day,
            )
        )
    got["paid_tickets"] = len(
        _read(rig, "select id from app.paid_tickets(%s, %s, %s)", locs, day, day)
    )
    return got


def _two_paid(rig: Rig, day: dt.date, tablet: UUID, cashier: UUID) -> tuple[p.Order, p.Order]:
    """A (28.00 and 45.00, 2 guests, paid by card at 14:31) and B (31.00, 3 guests, paid at
    15:31), both pushed."""
    a = edited(paid_order(rig, tablet, cashier, on(day), 2800, 4500), guests=2)
    b = edited(paid_order(rig, tablet, cashier, on(day, 15), 3100), guests=3)
    rig.push(tablet, orders=[a, b])
    return a, b


def _emptied(a: p.Order, manager: UUID, tablet: UUID, when: dt.datetime) -> p.Order:
    """A manager reopens A, voids every line and reverses its card: whole again, total 0."""
    return reopened(
        a,
        manager,
        tablet,
        when,
        lines=[void(x, manager, when, "cliente_cambio") for x in a.lines],
        payments=[reversed_(a.payments[0], manager, when)],
    )


ONLY_B = {
    "net_sales": 3100, "tickets": 1, "guests": 3, "avg_ticket": 3100, "day_guests": 3,
    "channel": [("dine_in", 3100, 1)], "hour": [("15:00", 3100, 1)],
    "payment_method": [("card", 3100, 1)], "paid_tickets": 1,
}  # fmt: skip


def test_a_ticket_kept_only_for_its_voids_counts_as_no_ticket(rig: Rig) -> None:
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    a, b = _two_paid(rig, DAY, tablet, cashier)
    emptied = _emptied(a, manager, tablet, on(DAY, 18))
    rig.push(tablet, orders=[emptied])
    rig.push(tablet, orders=[merged(emptied, b.id, manager, tablet, on(DAY, 19))])

    figures = _figures(rig, DAY)
    assert {k: figures[k] for k in ONLY_B} == ONLY_B
    [(_, staff_sales, staff_tickets)] = figures["staff"]  # one waiter, one ticket
    assert (staff_sales, staff_tickets) == (3100, 1)
    assert day_sales(rig, DAY) == ("ticket", 3100, 1)
    assert cancellations(rig, DAY) == (0, 0, [])

    got = found(rig, a.id)  # the ticket and its voids stay (TM-333)
    assert (got["status"], got["total"], got.get("voids_only")) == ("paid", 0, True)
    assert gap(rig, a.id) == "merged_away"
    assert found(rig, b.id).get("voids_only") is False


def test_a_cleared_merge_whose_lines_went_into_b_counts_no_ticket_but_its_payment(
    rig: Rig,
) -> None:
    """#457 item 3: A (2 guests, paid 73.00 by card) merged into B with its lines left on it, a
    manager clears it and A's lines count in B (#318). A counts no ticket and no guests (the
    readers' tickets, guests, average and the staff, channel and hour breakdowns are B's alone),
    but its card payment is still in the payment breakdown's money: the money was taken."""
    day = DAY + dt.timedelta(days=2)
    tablet = rig.device()
    cashier = rig.person("cashier")
    a, b = _two_paid(rig, day, tablet, cashier)
    rig.push(tablet, orders=[merged(a, b.id, cashier, tablet, on(day, 19))])
    assert gap(rig, a.id) == "held: merged_into"
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, a.id, change_seq=held_seq(rig, a.id), user_id=LUPITA
    )
    assert done.code == "cleared"
    assert gap(rig, a.id) == "merged_away"

    figures = _figures(rig, day)
    # every card peso, in B's one ticket: the method's tickets agree with the day's
    only_b = {**ONLY_B, "payment_method": [("card", 3100 + 7300, 1)]}
    assert {k: figures[k] for k in only_b} == only_b
    assert day_sales(rig, day) == ("ticket", 3100, 1)
    got = found(rig, a.id)
    assert (got["status"], got["total"], got.get("voids_only")) == ("paid", 0, True)
    assert [y["amount"] for y in got["payments"]] == [7300]


def test_a_fully_voided_paid_order_never_merged_still_counts_as_a_ticket(rig: Rig) -> None:
    """Only a merge-away marks a ticket: an emptied paid order that stays its own table is a
    ticket as before (#337 is about what a merge adds)."""
    day = DAY + dt.timedelta(days=1)
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    a, _ = _two_paid(rig, day, tablet, cashier)
    rig.push(tablet, orders=[_emptied(a, manager, tablet, on(day, 18))])

    figures = _figures(rig, day)
    assert (figures["tickets"], figures["guests"], figures["paid_tickets"]) == (2, 5, 2)
    assert day_sales(rig, day) == ("ticket", 3100, 2)
    got = found(rig, a.id)
    assert (got["status"], got["total"], got.get("voids_only")) == ("paid", 0, False)
