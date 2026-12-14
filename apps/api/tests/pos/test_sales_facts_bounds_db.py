"""TM-291 round 2: plausibility bounds, the batch's "data as of", a POS day's batch that no one
can roll back, and a payment reversed after the close.

An order past a bound (a line's qty above 9999, a unit price above 100,000.00 pesos, a line above
1,000,000.00, a ticket above 1,000,000.00, or a location-day's POS sales above 10,000,000.00) is
stored but its facts are held, with an `out_of_bounds` gap, as for any other held order.
"""

import datetime as dt
from uuid import uuid4

import psycopg
import pytest
from push_rig import Rig, at
from sales_rig import edited, found, gap, on, paid_order, ticket

from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 4, 1)
PESOS_100K = 10_000_000  # centavos
PESOS_1M = 100_000_000


def test_a_line_quantity_above_9999_is_held(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    edge = paid_order(rig, tablet, cashier, on(DAY), 100, qty="9999")
    over = paid_order(rig, tablet, cashier, on(DAY), 100, qty="10000")

    rig.push(tablet, orders=[edge, over])

    assert found(rig, edge.id)["total"] == 999_900
    assert rig.stored(over.id) is not None and ticket(rig, over.id) is None
    assert (gap(rig, edge.id), gap(rig, over.id)) == (None, "out_of_bounds")


def test_a_unit_price_above_100_000_pesos_is_held(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    edge = paid_order(rig, tablet, cashier, on(DAY), PESOS_100K)
    over = paid_order(rig, tablet, cashier, on(DAY), PESOS_100K + 1)

    rig.push(tablet, orders=[edge, over])

    assert found(rig, edge.id)["total"] == PESOS_100K
    assert ticket(rig, over.id) is None and gap(rig, over.id) == "out_of_bounds"


def test_a_ticket_or_a_line_above_1_000_000_pesos_is_held(rig: Rig) -> None:
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    edge = paid_order(rig, tablet, cashier, on(DAY), PESOS_100K, qty="10")
    over = paid_order(rig, tablet, cashier, on(DAY), PESOS_100K, PESOS_100K, qty="5.5")
    # a voided line counts in no total, but it is still a line of 1,100,000.00 pesos
    big = paid_order(rig, tablet, cashier, on(DAY), 2800, PESOS_100K, qty="11")
    void = p.LineVoid(at=on(DAY), by=manager, reason_code="cliente_cambio", was_prepared=False)
    lines = [big.lines[0], big.lines[1].model_copy(update={"void": void})]
    big = edited(big, lines=lines)
    big = edited(big, payments=[big.payments[0].model_copy(update={"amount": big.totals.total})])

    rig.push(tablet, orders=[edge, over, big])

    assert found(rig, edge.id)["total"] == PESOS_1M
    assert (ticket(rig, over.id), gap(rig, over.id)) == (None, "out_of_bounds")
    assert (ticket(rig, big.id), gap(rig, big.id)) == (None, "out_of_bounds")


def test_a_locations_pos_sales_of_a_day_stop_at_10_000_000_pesos(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    day = DAY + dt.timedelta(days=1)
    full = [paid_order(rig, tablet, cashier, on(day), PESOS_100K, qty="10") for _ in range(10)]
    rig.push(tablet, orders=full)
    assert all(gap(rig, o.id) is None for o in full)  # exactly 10,000,000.00: still counted

    one_more = paid_order(rig, tablet, cashier, on(day), 100)
    rig.push(tablet, orders=[one_more])

    assert (ticket(rig, one_more.id), gap(rig, one_more.id)) == (None, "out_of_bounds")


def test_the_pos_batch_shows_when_its_facts_last_changed(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    day = DAY + dt.timedelta(days=2)
    first = paid_order(rig, tablet, cashier, on(day, 9), 2800)
    rig.push(tablet, orders=[first])
    batch = found(rig, first.id)["batch_id"]
    was = _applied_at(rig, batch)

    later = paid_order(rig, tablet, cashier, on(day, 22), 4500)
    rig.push(tablet, orders=[later])
    assert found(rig, later.id)["batch_id"] == batch
    moved = _applied_at(rig, batch)
    assert moved > was  # the last sale's, not the first's

    rig.push(tablet, orders=[first, later], sent=at(10))  # nothing changes: nothing moves
    assert _applied_at(rig, batch) == moved


def _applied_at(rig: Rig, batch: str) -> dt.datetime:
    row = rig.conn.execute(
        "select applied_at from public.import_batch where id = %s::uuid", (batch,)
    ).fetchone()
    rig.conn.rollback()
    assert row is not None
    return row[0]  # type: ignore[no-any-return]


def test_a_pos_days_batch_cannot_be_rolled_back(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY + dt.timedelta(days=3)), 2800)
    rig.push(tablet, orders=[order])
    batch = found(rig, order.id)["batch_id"]

    with pytest.raises(psycopg.errors.ObjectNotInPrerequisiteState, match="POS"):
        rig.conn.execute("select app.rollback_batch(%s::uuid, null)", (batch,))
    rig.conn.rollback()
    assert found(rig, order.id)["batch_status"] == "applied"


def test_a_payment_reversed_after_the_close_stays_held_even_when_paid_again(rig: Rig) -> None:
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    day = DAY + dt.timedelta(days=4)
    order = paid_order(rig, tablet, cashier, on(day), 2800, 4500)
    rig.push(tablet, orders=[order])
    paid = order.payments[0]
    before = found(rig, order.id)

    # reversed after the close, with nothing in its place: a closed order that owes its total is
    # `sync_conflict`, so the facts keep their last clean version (round 3, decision 1)
    reversal = p.PaymentReversal(at=on(day, 23), by=manager, reason_code="cobro_doble")
    reversed_ = edited(order, payments=[paid.model_copy(update={"reversal": reversal})])
    rig.push(tablet, orders=[reversed_])
    assert found(rig, order.id) == before
    assert gap(rig, order.id) == "held: sync_conflict"

    # paid again in cash: the payments add up again, but the reversal was made while the order
    # stood closed (#831, no reopening before it), so it stays held for a person
    cash = paid.model_copy(
        update={"id": uuid4(), "method": p.PaymentMethod.cash, "tip": 0, "reference": None}
    )
    repaid = edited(reversed_, payments=[*reversed_.payments, cash])
    rig.push(tablet, orders=[repaid])
    assert found(rig, order.id) == before
    assert gap(rig, order.id) == "held: sync_conflict"
