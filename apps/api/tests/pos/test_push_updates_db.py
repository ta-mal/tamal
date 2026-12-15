"""TM-162: a push that changes what the server already holds. Each test stores a document, pushes
it again with one change (a send, a void, a reversal, a replaced line, a re-split, a close) and
reads the stored document back: the change is in the database and took a sync number.

A set-once fact keeps the earliest one (contract 03 section 5.1): an earlier void, send,
reversal or close that arrives after a later one replaces it, and the push that brings it lands
like any other.
"""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

import pytest
from pos_documents import priced
from push_rig import T0, Rig, at

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResponse

pytestmark = pytest.mark.db


def outcomes(response: PushResponse) -> list[str]:
    return [r.outcome.value for r in response.results]


def edited(order: p.Order, **update: Any) -> p.Order:
    """The order as a device holds it after a local change: amounts computed again."""
    return priced(order.model_copy(update=update))


def with_line(order: p.Order, line_id: UUID, **update: Any) -> p.Order:
    lines = [x.model_copy(update=update) if x.id == line_id else x for x in order.lines]
    return edited(order, lines=lines)


def void(minutes: float, by: UUID, reason: str = "error_captura") -> p.LineVoid:
    return p.LineVoid(at=at(minutes), by=by, reason_code=reason, was_prepared=False)


def stored(rig: Rig, order_id: UUID) -> p.Order:
    found = rig.stored(order_id)
    assert found is not None
    return found


def test_a_send_and_a_void_reach_the_stored_line_and_the_earliest_stands(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    waiter, manager = rig.person("waiter"), rig.person("manager")
    rig.push(a, sessions=[rig.session(a, waiter, at(-1)), rig.session(a, manager, at(-1))])
    rig.push(b, sessions=[rig.session(b, waiter, at(-1)), rig.session(b, manager, at(-1))])
    check = uuid4()
    line = rig.line(a, check, waiter)
    order = rig.order(a, waiter, [line, rig.line(a, check, waiter, price=4500, t=1)], check=check)
    rig.push(a, orders=[order])

    head = rig.head()
    sent = with_line(order, line.id, sent_at=at(2))
    assert outcomes(rig.push(a, orders=[sent])) == ["merged"]
    assert stored(rig, order.id).lines[0].sent_at == at(2)
    assert rig.head() > head

    head = rig.head()
    voided = with_line(sent, line.id, void=void(5, manager))
    assert outcomes(rig.push(a, orders=[voided])) == ["merged"]
    kept = stored(rig, order.id)
    assert kept.lines[0].void == void(5, manager)
    assert kept.totals.total == 4500
    assert rig.head() > head

    # tablet b sent and voided the same line offline, each a little earlier
    head = rig.head()
    on_b = with_line(order, line.id, sent_at=at(1), void=void(4, manager, "cliente_cambio"))
    assert outcomes(rig.push(b, orders=[on_b])) == ["merged"]
    kept = stored(rig, order.id)
    assert kept.lines[0].sent_at == at(1)
    assert kept.lines[0].void == void(4, manager, "cliente_cambio")
    assert rig.head() > head
    # a's later copy changes nothing now
    assert outcomes(rig.push(a, orders=[voided])) == ["unchanged"]


def test_a_reversal_reaches_the_stored_payment_and_the_earliest_stands(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    rig.push(a, sessions=[rig.session(a, cashier, at(-1)), rig.session(a, manager, at(-1))])
    rig.push(b, sessions=[rig.session(b, manager, at(-1))])
    check = uuid4()
    paid = rig.order(a, cashier, [rig.line(a, check, cashier)], check=check)
    payment = p.Payment(
        id=uuid4(), check_id=check, shift_id=uuid4(), method=p.PaymentMethod.card,
        amount=paid.totals.total, created_at=at(3), created_by=cashier, device_id=a,
    )  # fmt: skip
    paid = edited(paid, payments=[payment])
    rig.push(a, orders=[paid])

    def reversed_at(minutes: float, reason: str) -> p.Order:
        reversal = p.PaymentReversal(at=at(minutes), by=manager, reason_code=reason)
        return edited(paid, payments=[payment.model_copy(update={"reversal": reversal})])

    head = rig.head()
    assert outcomes(rig.push(a, orders=[reversed_at(20, "cobro_doble")])) == ["merged"]
    kept = stored(rig, paid.id)
    assert kept.payments[0].reversal is not None and kept.payments[0].reversal.at == at(20)
    assert kept.totals.paid == 0
    assert rig.head() > head

    head = rig.head()
    assert outcomes(rig.push(b, orders=[reversed_at(15, "tarjeta_rechazada")])) == ["merged"]
    reversal = stored(rig, paid.id).payments[0].reversal
    assert reversal is not None
    assert (reversal.at, reversal.reason_code) == (at(15), "tarjeta_rechazada")
    assert rig.head() > head


def test_a_replacement_line_supersedes_the_stored_one(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    rig.push(tablet, sessions=[rig.session(tablet, waiter, at(-1))])
    check = uuid4()
    first = rig.line(tablet, check, waiter)
    order = rig.order(tablet, waiter, [first], check=check)
    rig.push(tablet, orders=[order])

    head = rig.head()
    two = rig.line(tablet, check, waiter, qty="2", t=2).model_copy(
        update={"replaces_line_id": first.id}
    )
    changed = edited(order, lines=[first, two])
    assert outcomes(rig.push(tablet, orders=[changed])) == ["merged"]

    kept = stored(rig, order.id)
    lines = {x.id: x for x in kept.lines}
    assert lines[first.id].superseded_by == two.id
    assert lines[two.id].superseded_by is None
    assert kept.totals.total == 2 * 2800
    assert kept == changed
    assert rig.head() > head


def test_a_new_split_renumbers_the_checks_and_drops_the_empty_one(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    rig.push(tablet, sessions=[rig.session(tablet, waiter, at(-1))])
    one, two, three = uuid4(), uuid4(), uuid4()

    def checks(*numbered: tuple[UUID, int]) -> list[p.Check]:
        zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
        return [p.Check(id=c, seq=n, status=p.CheckStatus.open, totals=zero) for c, n in numbered]

    order = rig.order(
        tablet, waiter, [rig.line(tablet, one, waiter)], check=one,
        split_mode=p.SplitMode.by_item, checks=checks((one, 1), (two, 2)),
    )  # fmt: skip
    rig.push(tablet, orders=[order])
    assert {c.id for c in stored(rig, order.id).checks} == {one, two}

    head = rig.head()
    split = edited(
        order,
        checks=checks((three, 1), (one, 2)),
        changed_at=p.OrderChangedAt(split=at(5)),
        updated_at=at(5),
    )
    assert outcomes(rig.push(tablet, orders=[split])) == ["merged"]

    kept = stored(rig, order.id)
    assert [(c.id, c.seq) for c in kept.checks] == [(three, 1), (one, 2)]
    assert kept == split
    assert rig.count("select count(*) from public.pos_check where id = %s", two) == 0
    assert rig.head() > head


def shift_of(rig: Rig, device: UUID, cashier: UUID) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=rig.here, device_id=device, business_date=T0.date(),
        opened_at=at(-30), opened_by=cashier, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip


def closed(shift: p.Shift, minutes: float, by: UUID, counted: int) -> p.Shift:
    close = p.ShiftClose(
        at=at(minutes), by=by, counted_cash=counted, expected_cash=100000,
        difference=counted - 100000,
    )  # fmt: skip
    return shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": close.at}
    )


def test_a_stored_shift_is_closed_and_an_earlier_close_replaces_a_later_one(rig: Rig) -> None:
    a, b = rig.device(), rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    rig.push(a, sessions=[rig.session(a, cashier, at(-40))])
    rig.push(b, sessions=[rig.session(b, manager, at(-40))])
    shift = shift_of(rig, a, cashier)
    rig.push(a, shifts=[shift])

    def stored_shift() -> p.Shift:
        row = rig.conn.execute(
            "select app.pos_shift_document(%s, %s)::text", (rig.tenant, shift.id)
        ).fetchone()
        rig.conn.rollback()
        assert row is not None and row[0] is not None
        return p.Shift.model_validate_json(row[0])

    head = rig.head()
    late = closed(shift, 60, manager, 99000)
    assert outcomes(rig.push(b, shifts=[late])) == ["merged"]
    assert stored_shift().close == late.close
    assert rig.head() > head

    # a closed its own drawer earlier, offline; its sales come in the same push
    head = rig.head()
    early = closed(shift, 50, cashier, 100500)
    check = uuid4()
    sale = rig.order(a, cashier, [rig.line(a, check, cashier)], check=check)
    answer = rig.push(a, shifts=[early], orders=[sale], sent=at(61))
    assert outcomes(answer) == ["merged", "applied"]
    kept = stored_shift()
    assert kept.close == early.close
    assert kept.status is p.ShiftStatus.closed
    assert rig.head() > head
    assert rig.stored(sale.id) is not None


def test_an_instant_out_of_any_calendar_is_stored_at_the_edge_and_flagged(rig: Rig) -> None:
    """#1009: the sale happened, so it is never refused for its clock; the good one is untouched."""
    tablet = rig.device()
    waiter = rig.person("waiter")
    good = rig.order(tablet, waiter)
    ancient = dt.datetime(1, 1, 1, tzinfo=dt.UTC)
    bad = rig.order(tablet, waiter, opened_at=ancient, updated_at=ancient)

    answer = rig.push(tablet, orders=[good, bad])

    assert outcomes(answer) == ["applied", "applied"]
    assert "clock_skew" not in answer.results[0].flags and "clock_skew" in answer.results[1].flags
    kept = rig.stored(bad.id)
    assert kept is not None and kept.opened_at == dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
    assert rig.stored(good.id) is not None


def test_a_close_with_a_wrong_difference_pushed_twice_is_unchanged_the_second_time(
    rig: Rig,
) -> None:
    a = rig.device()
    cashier = rig.person("cashier")
    rig.push(a, sessions=[rig.session(a, cashier, at(-40))])
    shift = shift_of(rig, a, cashier)
    rig.push(a, shifts=[shift])
    wrong = closed(shift, 50, cashier, 100500)
    assert wrong.close is not None
    wrong = wrong.model_copy(
        update={"close": wrong.close.model_copy(update={"difference": 777})}
    )  # not counted - expected

    assert outcomes(rig.push(a, shifts=[wrong])) == ["merged"]
    head = rig.head()
    assert outcomes(rig.push(a, shifts=[wrong])) == ["unchanged"]
    assert rig.head() == head
