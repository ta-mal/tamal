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
from pos_documents import priced
from push_rig import Rig, at

from mermia_api.pos import push_store, sales_facts
from tamal_contracts import pos as p

pytestmark = pytest.mark.db

MX = dt.timezone(dt.timedelta(hours=-6))


def day(n: int) -> dt.datetime:
    """14:00 on a day no seed or other test sells on, so the day's readers see only this test."""
    return dt.datetime(2027, 2, 1, 14, 0, tzinfo=MX) + dt.timedelta(days=n)


def edited(order: p.Order, **update: Any) -> p.Order:
    return priced(order.model_copy(update=update))


def ticket(rig: Rig, order_id: UUID) -> dict[str, Any] | None:
    row = rig.conn.execute(
        """select to_jsonb(t) || jsonb_build_object(
                    'source_kind', s.kind, 'batch_status', b.status, 'slice_key', b.slice_key,
                    'lines', (select coalesce(jsonb_agg(to_jsonb(l) order by l.external_id),
                                              '[]')
                              from public.sale_line l where l.ticket_id = t.id),
                    'payments', (select coalesce(jsonb_agg(to_jsonb(y) order by y.external_id),
                                                 '[]')
                                 from public.payment y where y.ticket_id = t.id))
           from public.sale_ticket t
           join public.source s on s.id = t.source_id
           join public.import_batch b on b.id = t.batch_id
           where t.tenant_id = %s and t.external_id = %s""",
        (rig.tenant, str(order_id)),
    ).fetchone()
    rig.conn.rollback()
    return None if row is None else dict(row[0])


def found(rig: Rig, order_id: UUID) -> dict[str, Any]:
    got = ticket(rig, order_id)
    assert got is not None, "the order has no ticket"
    return got


def paid_order(rig: Rig, device: UUID, by: UUID, when: dt.datetime, *prices: int) -> p.Order:
    check = uuid4()
    lines = [
        rig.line(device, check, by, price=price).model_copy(
            update={"created_at": when + dt.timedelta(minutes=n)}
        )
        for n, price in enumerate(prices)
    ]
    order = rig.order(
        device, by, lines, check=check, opened_at=when, business_date=when.date(), updated_at=when
    )
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=uuid4(), method=p.PaymentMethod.card,
        amount=order.totals.total, tip=1000, reference="4242",
        created_at=when + dt.timedelta(minutes=30), created_by=by, device_id=device,
    )  # fmt: skip
    return edited(
        order,
        payments=[pay],
        status=p.OrderStatus.closed,
        closed_at=when + dt.timedelta(minutes=31),
        updated_at=when + dt.timedelta(minutes=31),
    )


def test_a_closed_order_becomes_a_paid_ticket_that_the_readers_count(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    order = paid_order(rig, tablet, waiter, day(0), 2800, 4500)
    assert ticket(rig, order.id) is None

    assert [r.outcome.value for r in rig.push(tablet, orders=[order]).results] == ["applied"]

    got = found(rig, order.id)
    assert (got["source_kind"], got["batch_status"]) == ("mermia_pos", "applied")
    assert got["slice_key"] == f"mermia_pos:{rig.here}:{day(0).date()}"
    assert (got["status"], got["business_date"], got["location_id"]) == (
        "paid", str(day(0).date()), str(rig.here),
    )  # fmt: skip
    assert (got["total"], got["tax"], got["tip"], got["discount"]) == (7300, 1007, 1000, 0)
    assert got["subtotal"] == 7300 - 1007
    assert got["staff_id"] == str(waiter) and got["channel"] == "dine_in"
    assert sorted(x["net"] for x in got["lines"]) == [2800, 4500]
    assert {x["external_id"] for x in got["lines"]} == {str(x.id) for x in order.lines}
    assert [(y["method"], y["amount"], y["tip"], y["provider_ref"]) for y in got["payments"]] == [
        ("card", 7300, 1000, "4242")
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
    waiter = rig.person("waiter")
    order = paid_order(rig, tablet, waiter, day(1), 2800)
    rig.push(tablet, orders=[order])
    before = found(rig, order.id)

    again = rig.push(tablet, orders=[order], sent=at(10))
    assert [r.outcome.value for r in again.results] == ["unchanged"]
    assert found(rig, order.id) == before


def test_late_facts_change_the_ticket_on_its_own_business_date(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    waiter, manager = rig.person("waiter"), rig.person("manager")
    order = paid_order(rig, a, waiter, day(2), 2800, 4500)
    rig.push(a, orders=[order])
    first = found(rig, order.id)

    # a late void of the 45.00 line, from another tablet
    late = day(3)  # pushed the next day: the ticket stays on its own date
    gone = order.lines[1]
    void = p.LineVoid(at=late, by=manager, reason_code="cliente_cambio", was_prepared=True)
    voided = edited(order, lines=[order.lines[0], gone.model_copy(update={"void": void})])
    assert [r.outcome.value for r in rig.push(b, orders=[voided]).results] == ["merged"]
    got = found(rig, order.id)
    assert got["id"] == first["id"] and got["business_date"] == str(day(2).date())
    assert got["total"] == 2800
    lines = {x["external_id"]: x for x in got["lines"]}
    assert lines[str(gone.id)]["is_void"] is True
    assert lines[str(gone.id)]["net"] == 4500  # what was voided
    assert lines[str(gone.id)]["void_reason"] == "cliente_cambio"
    assert lines[str(gone.id)]["voided_by"] == str(manager)

    # a late reversal of the payment: it is no payment
    reversal = p.PaymentReversal(at=late, by=manager, reason_code="cobro_doble")
    reversed_ = edited(
        voided, payments=[voided.payments[0].model_copy(update={"reversal": reversal})]
    )
    rig.push(b, orders=[reversed_])
    got = found(rig, order.id)
    assert got["payments"] == [] and got["tip"] == 0

    # reopened: no facts; closed again: the facts are back
    reopened = edited(reversed_, status=p.OrderStatus.open, reopen_count=1)
    rig.push(b, orders=[reopened])
    assert ticket(rig, order.id) is None
    closed = edited(reopened, status=p.OrderStatus.closed, closed_at=late)
    rig.push(b, orders=[closed])
    again = found(rig, order.id)
    assert again["id"] == first["id"] and again["total"] == 2800
    assert again["closed_at"] is not None


def _versions(rig: Rig, a: UUID, b: UUID, waiter: UUID, manager: UUID) -> list[p.Order]:
    """Three versions of one new order, from two tablets offline: a opens it with two lines; b
    adds a line and voids a's first; a closes and is paid for what it knew."""
    check = uuid4()
    first = rig.line(a, check, waiter, price=2800)
    second = rig.line(a, check, waiter, price=4500, t=1)
    opened = rig.order(
        a, waiter, [first, second], check=check, opened_at=day(5), business_date=day(5).date(),
        updated_at=day(5),
    )  # fmt: skip
    void = p.LineVoid(at=day(5), by=manager, reason_code="cliente_cambio", was_prepared=False)
    on_b = edited(
        opened,
        lines=[first.model_copy(update={"void": void}), second, rig.line(b, check, waiter, t=2)],
    )
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=uuid4(), method=p.PaymentMethod.cash,
        amount=opened.totals.total, created_at=at(20), created_by=waiter, device_id=a,
    )  # fmt: skip
    closed = edited(opened, payments=[pay], status=p.OrderStatus.closed, closed_at=at(21))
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
    waiter, manager = rig.person("waiter"), rig.person("manager")
    shapes: list[Shape] = []
    for order_of_arrival in itertools.permutations(range(3)):
        versions = _versions(rig, a, b, waiter, manager)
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
    waiter = rig.person("waiter")
    order = paid_order(rig, tablet, waiter, day(6), 2800, 4500)
    stranger = order.lines[1].model_copy(update={"menu_item_id": uuid4()})
    order = edited(order, lines=[order.lines[0], stranger])

    answer = rig.push(tablet, orders=[order])
    assert answer.results[0].outcome.value == "applied"
    assert p.SyncFlag.unknown_menu_item in answer.results[0].flags
    got = found(rig, order.id)
    assert got["total"] == 7300  # the sale counts whole
    assert [x["external_id"] for x in got["lines"]] == [str(order.lines[0].id)]


def test_the_facts_take_no_sync_number_and_projecting_again_writes_nothing(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    order = paid_order(rig, tablet, waiter, day(7), 2800)
    rig.push(tablet, orders=[order])
    head, before = rig.head(), found(rig, order.id)
    facts = sales_facts.project(order)
    assert facts is not None

    with rig.conn.transaction():
        rig.conn.execute("set local role service_role")
        left_out = push_store.project(rig.conn, tablet, order.id, facts)
    assert left_out == 0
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
    waiter = rig.person("waiter")
    order = paid_order(rig, tablet, waiter, day(8), 2800).model_copy(update={"id": other[0]})
    rig.push(tablet, orders=[order])

    got = found(rig, order.id)
    assert got["id"] != str(other[0])
    after = rig.conn.execute(
        "select version, total from public.sale_ticket where id = %s", (other[0],)
    ).fetchone()
    rig.conn.rollback()
    assert after == (other[1], other[2])


def test_facts_the_database_refuses_never_refuse_the_sale(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    order = paid_order(rig, tablet, waiter, day(9), 2800)
    real = sales_facts.project

    def broken(document: p.Order) -> sales_facts.TicketFacts | None:
        facts = real(document)
        assert facts is not None
        return sales_facts.TicketFacts(**{**_fields(facts), "channel": "not_a_channel"})

    monkeypatch.setattr(sales_facts, "project", broken)  # push_apply calls it through the module
    answer = rig.push(tablet, orders=[order])

    assert [r.outcome.value for r in answer.results] == ["applied"]
    assert rig.stored(order.id) is not None
    assert ticket(rig, order.id) is None
    assert any(r.levelname == "ERROR" and "sales facts" in r.getMessage() for r in caplog.records)


def _fields(facts: sales_facts.TicketFacts) -> dict[str, Any]:
    return {name: getattr(facts, name) for name in sales_facts.TicketFacts.__slots__}
