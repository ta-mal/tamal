"""TM-291: closed POS orders reach the sales facts the MermIA readers use, through a real push
(`mermia_api.pos.push_apply`) against the local database.

A closed order is a paid ticket of the tenant's `mermia_pos` source, in the live batch of its
location and business date; what a later push changes (a void, a reversal, a reopening) changes
its facts, on the same business date; pushing the same documents in any order gives the same
facts; nothing of it takes a sync number (TM-161's counter) and a re-push writes nothing.
"""

import datetime as dt
import itertools
from typing import Any
from uuid import UUID, uuid4

import pytest
from merge_rig import reopened as _reopened
from push_rig import Rig, at
from sales_rig import MX, edited, found, gap, paid_order, ticket

from mermia_api.pos import push_store, sales_facts
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]


def day(n: int) -> dt.datetime:
    """14:00 on a day no seed or other test sells on, so the day's readers see only this test."""
    return dt.datetime(2027, 2, 1, 14, 0, tzinfo=MX) + dt.timedelta(days=n)


def test_a_closed_order_becomes_a_paid_ticket_that_the_readers_count(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, day(0), 2800, 4500)
    assert ticket(rig, order.id) is None

    assert [r.outcome.value for r in rig.push(tablet, orders=[order]).results] == ["applied"]

    got = found(rig, order.id)
    assert (got["source_kind"], got["batch_status"]) == ("mermia_pos", "applied")
    assert got["slice_key"] == f"mermia_pos:{rig.here}:{day(0).date()}"
    assert (got["status"], got["business_date"], got["location_id"]) == (
        "paid", str(day(0).date()), str(rig.here),
    )  # fmt: skip
    assert (got["total"], got["tax"], got["tip"], got["discount"]) == (7300, 1007, 730, 0)
    assert got["subtotal"] == 7300 - 1007
    assert got["staff_id"] == str(cashier) and got["channel"] == "dine_in"
    assert sorted(x["net"] for x in got["lines"]) == [2800, 4500]
    assert {x["external_id"] for x in got["lines"]} == {str(x.id) for x in order.lines}
    assert [(y["method"], y["amount"], y["tip"], y["provider_ref"]) for y in got["payments"]] == [
        ("card", 7300, 730, "4242")
    ]

    rig.conn.execute("set local role postgres")  # the readers' views, without a person's RLS
    row = rig.conn.execute(
        """select v.grain, v.net_sales, v.tickets from app.v_daily_sales v
           where v.location_id = %s and v.business_date = %s""",
        (rig.here, day(0).date()),
    ).fetchone()
    items = rig.conn.execute(
        """select sum(units), sum(net) from app.v_item_sales_daily
           where location_id = %s and business_date = %s""",
        (rig.here, day(0).date()),
    ).fetchone()
    rig.conn.rollback()
    assert row == ("ticket", 7300, 1)
    assert items is not None and (int(items[0]), items[1]) == (2, 7300)


def test_the_same_push_again_writes_no_fact(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, day(1), 2800)
    rig.push(tablet, orders=[order])
    before = found(rig, order.id)

    again = rig.push(tablet, orders=[order], sent=at(10))
    assert [r.outcome.value for r in again.results] == ["unchanged"]
    assert found(rig, order.id) == before


def test_late_facts_change_the_ticket_on_its_own_business_date(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    order = paid_order(rig, a, cashier, day(2), 2800, 4500)
    rig.push(a, orders=[order])
    first = found(rig, order.id)

    # a late void of the paid 45.00 line, alone, leaves the order paid more than it owes
    # (`sync_conflict`): the facts keep their last clean version (round 3, decision 1)
    late = day(3)  # pushed the next day: the ticket stays on its own date
    gone = order.lines[1]
    void = p.LineVoid(at=late, by=manager, reason_code="cliente_cambio", was_prepared=True)
    voided = edited(order, lines=[order.lines[0], gone.model_copy(update={"void": void})])
    assert [r.outcome.value for r in rig.push(b, orders=[voided]).results] == ["merged"]
    assert found(rig, order.id) == first
    assert gap(rig, order.id) == "held: sync_conflict"

    # the card is reversed and 28.00 taken in cash: the order is whole again, and its ticket
    # changes on its own business date, with the void at what was voided
    reversal = p.PaymentReversal(at=late, by=manager, reason_code="cobro_doble")
    cash = order.payments[0].model_copy(
        update={"id": uuid4(), "method": p.PaymentMethod.cash, "amount": 2800, "tip": 0,
                "reference": None, "created_at": late, "created_by": manager}
    )  # fmt: skip
    settled = _reopened(  # the tablet reopens before it reverses a payment (#831)
        voided,
        manager,
        b,
        late,
        payments=[voided.payments[0].model_copy(update={"reversal": reversal}), cash],
    )
    rig.push(b, orders=[settled])
    got = found(rig, order.id)
    assert got["id"] == first["id"] and got["business_date"] == str(day(2).date())
    assert (got["total"], got["tip"]) == (2800, 0)
    lines = {x["external_id"]: x for x in got["lines"]}
    assert lines[str(gone.id)]["is_void"] is True
    assert lines[str(gone.id)]["net"] == 4500  # what was voided
    assert lines[str(gone.id)]["void_reason"] == "cliente_cambio"
    assert lines[str(gone.id)]["voided_by"] == str(manager)
    assert [(y["method"], y["amount"]) for y in got["payments"]] == [("cash", 2800)]
    assert gap(rig, order.id) is None

    # reopened: no facts; closed again: the facts are back, on the same ticket
    reopened = _reopened(settled, manager, b, late, status=p.OrderStatus.open)
    rig.push(b, orders=[reopened])
    assert ticket(rig, order.id) is None
    assert gap(rig, order.id) is None  # an open order owes no facts
    closed = edited(reopened, status=p.OrderStatus.closed, closed_at=late)
    rig.push(b, orders=[closed])
    again = found(rig, order.id)
    assert again["id"] == first["id"] and again["total"] == 2800
    assert again["closed_at"] is not None
    assert gap(rig, order.id) is None


def _versions(rig: Rig, a: UUID, b: UUID, cashier: UUID, manager: UUID) -> list[p.Order]:
    """Three versions of one new order, from two tablets offline: a opens it with two lines; b
    adds a line and voids a's first; a closes and is paid for what it knew."""
    check = uuid4()
    # TM-2153: every act on the order's own day, so the pushes can reach the server on it
    first = rig.line(a, check, cashier, price=2800).model_copy(update={"created_at": day(5)})
    second = rig.line(a, check, cashier, price=4500).model_copy(
        update={"created_at": day(5) + dt.timedelta(minutes=1)}
    )
    opened = rig.order(
        a, cashier, [first, second], check=check, opened_at=day(5), business_date=day(5).date(),
        updated_at=day(5),
    )  # fmt: skip
    # #1092: an act new to the server is stamped no earlier than the order's `opened_at`.
    third = rig.line(b, check, cashier, t=2).model_copy(
        update={"created_at": day(5) + dt.timedelta(minutes=2)}
    )
    void = p.LineVoid(at=day(5), by=manager, reason_code="cliente_cambio", was_prepared=False)
    on_b = edited(
        opened,
        lines=[first.model_copy(update={"void": void}), second, third],
    )
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=uuid4(), method=p.PaymentMethod.cash,
        amount=opened.totals.total, created_at=day(5) + dt.timedelta(minutes=20),
        created_by=cashier, device_id=a,
    )  # fmt: skip
    closed = edited(
        opened,
        payments=[pay],
        status=p.OrderStatus.closed,
        closed_at=day(5) + dt.timedelta(minutes=21),
    )
    return [opened, on_b, closed]


Shape = tuple[dict[str, Any], list[tuple[Any, ...]], list[tuple[Any, ...]]]


def _shape(got: dict[str, Any]) -> Shape:
    """A ticket's facts without its ids, to compare tickets of different orders."""
    keep = ("status", "business_date", "subtotal", "discount", "tax", "tip", "total", "channel")
    lines = sorted(
        (x["unit_price"], x["qty"], x["net"], x["tax"], x["discount"], x["is_void"])
        for x in got["lines"]
    )
    payments = sorted((y["method"], y["amount"], y["tip"]) for y in got["payments"])
    return ({k: got[k] for k in keep}, lines, payments)


def test_pushing_the_same_documents_in_any_order_gives_the_same_facts(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    shapes: list[Shape] = []
    for order_of_arrival in itertools.permutations(range(3)):
        versions = _versions(rig, a, b, cashier, manager)
        devices = [a, b, a]
        for n in order_of_arrival:
            rig.push(devices[n], orders=[versions[n]])
        shapes.append(_shape(found(rig, versions[0].id)))
    assert all(shape == shapes[0] for shape in shapes), shapes
    facts, lines, payments = shapes[0]
    assert facts["total"] == 4500 + 2800  # b's new line and a's second; a's first voided
    assert [x[5] for x in lines].count(True) == 1
    assert payments == [("cash", 7300, 0)]


def test_a_line_of_an_item_the_server_does_not_know_is_left_out(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, day(6), 2800, 4500)
    stranger = order.lines[1].model_copy(update={"menu_item_id": uuid4()})
    order = edited(order, lines=[order.lines[0], stranger])

    answer = rig.push(tablet, orders=[order])
    assert answer.results[0].outcome.value == "applied"
    assert p.SyncFlag.unknown_menu_item in answer.results[0].flags
    got = found(rig, order.id)
    assert got["total"] == 7300  # the sale counts whole
    assert [x["external_id"] for x in got["lines"]] == [str(order.lines[0].id)]
    assert gap(rig, order.id) == "unknown_item"  # the reconcile finds the line left out


def test_the_facts_take_no_sync_number_and_projecting_again_writes_nothing(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, day(7), 2800)
    rig.push(tablet, orders=[order])
    head, before = rig.head(), found(rig, order.id)
    facts = sales_facts.project(order)
    assert facts is not None

    with rig.conn.transaction():
        rig.conn.execute("set local role service_role")
        held = push_store.project(rig.conn, tablet, order.id, facts)
    assert held is None  # nothing held, nothing to look at
    assert rig.head() == head
    assert found(rig, order.id) == before  # same version, same updated_at

    with rig.conn.transaction():
        rig.conn.execute("set local role service_role")
        push_store.project(rig.conn, tablet, order.id, None)
    assert ticket(rig, order.id) is None
    assert rig.head() == head


def test_a_sales_ticket_imported_from_elsewhere_is_never_touched(rig: Rig) -> None:
    other = rig.conn.execute(
        """select t.id, t.version, t.total from public.sale_ticket t
           join public.source s on s.id = t.source_id
           where t.tenant_id = %s and s.kind <> 'mermia_pos' order by t.id limit 1""",
        (rig.tenant,),
    ).fetchone()
    rig.conn.rollback()
    if other is None:
        pytest.skip("the seed has no imported ticket for this tenant")
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, day(8), 2800).model_copy(update={"id": other[0]})
    rig.push(tablet, orders=[order])

    got = found(rig, order.id)
    assert got["id"] != str(other[0])
    after = rig.conn.execute(
        "select version, total from public.sale_ticket where id = %s", (other[0],)
    ).fetchone()
    rig.conn.rollback()
    assert after == (other[1], other[2])
