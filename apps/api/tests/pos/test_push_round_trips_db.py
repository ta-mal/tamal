"""TM-523: a push waits on the database a fixed number of times, whatever its size.

On staging every statement is a network round trip, and a push of 200 orders ran about 1,220 of
them, six an order (#452): it passed the 8 s push cap and the tablet would retry it for ever. The
documents of a push are now written, and their sales facts projected, in one call
(`app.pos_push_write_all`), each in its own subtransaction as before: what one document breaks
still drops it alone, and what is not a document's error still fails the whole push.
"""

import datetime as dt
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import psycopg
import pytest
from push_rig import Rig
from reproject_rig import broken_for
from sales_rig import SALES_TODAY, found, gap, on, paid_order, ticket
from test_push_refusals_db import refusing
from wire_rig import Wire

from mermia_api.pos import sales_facts
from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRejection, PushResponse

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

Conn = psycopg.Connection[Any]
DAY = dt.date(2027, 3, 1)
MOST = 23
"""Round trips a push of orders may take, whatever its size (the settings, who the device is,
the locks, the reads, the write, the folio check and the commit, and the short transaction that
empties the outbox report first, #904, #911; #1811: the location's stations, one read)."""


@contextmanager
def through(wire: Wire) -> Iterator[Conn]:
    with psycopg.connect(wire.url) as conn:
        conn.execute("set role service_role")
        conn.execute(f"set app.today = '{SALES_TODAY.isoformat()}'")
        conn.commit()
        yield conn


def counted(rig: Rig, db_url: str, orders: list[p.Order]) -> tuple[int, PushResponse]:
    """The round trips of one push of `orders` (without the PIN sessions the rig pushes first)."""
    tablet = orders[0].device_id
    rig.push(tablet, sessions=rig._sessions_behind(tablet, orders), sent=max(
        o.updated_at for o in orders))  # fmt: skip
    rig.prove = False
    try:
        with Wire(db_url) as wire, through(wire) as conn:
            before = wire.round_trips
            answer = rig.push(tablet, orders=orders, conn=conn)
            return wire.round_trips - before, answer
    finally:
        rig.prove = True


def test_a_push_takes_the_same_round_trips_for_1_order_as_for_40(rig: Rig, db_url: str) -> None:
    cashier = rig.person("cashier")
    one = [paid_order(rig, rig.device(), cashier, on(DAY), 2800)]
    tablet = rig.device()
    many = [paid_order(rig, tablet, cashier, on(DAY, 13), 2800, 4500) for _ in range(40)]

    small, answer_small = counted(rig, db_url, one)
    big, answer_big = counted(rig, db_url, many)

    assert {r.outcome for r in [*answer_small.results, *answer_big.results]} == {
        PushOutcome.applied
    }
    assert all(found(rig, o.id)["status"] == "paid" for o in [*one, *many]), "facts written"
    assert big == small, f"40 orders took {big} round trips, one took {small}"
    assert small <= MOST, f"a push of one order took {small} round trips"


def test_what_one_document_breaks_still_drops_it_alone_inside_the_one_call(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """In one push: an order the database refuses (rejected, nothing of it stored), an order
    whose facts it refuses (stored, gap `refused`, an ERROR line), and two good ones around
    them."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    good = paid_order(rig, tablet, cashier, on(DAY), 2800)
    bad = paid_order(rig, tablet, cashier, on(DAY), 2800).model_copy(update={"note": "rechazar"})
    sick = paid_order(rig, tablet, cashier, on(DAY), 4500)
    later = paid_order(rig, tablet, cashier, on(DAY), 1500)
    monkeypatch.setattr(sales_facts, "project", broken_for({sick.id}))
    rule = (
        "alter table public.pos_order add constraint push_test_refuses"
        " check (note is distinct from 'rechazar') not valid"
    )
    with refusing(db_url, rule):
        answer = rig.push(tablet, orders=[good, bad, sick, later])

    assert [(r.outcome, r.code) for r in answer.results] == [
        (PushOutcome.applied, None),
        (PushOutcome.rejected, PushRejection.invalid),
        (PushOutcome.applied, None),
        (PushOutcome.applied, None),
    ]
    assert "push_test_refuses" in (answer.results[1].message or "")
    assert rig.stored(bad.id) is None and ticket(rig, bad.id) is None
    assert rig.stored(sick.id) is not None and ticket(rig, sick.id) is None
    assert gap(rig, sick.id) == "refused"
    assert found(rig, good.id)["total"] == good.totals.total
    assert found(rig, later.id)["total"] == later.totals.total
    errors = [r.getMessage() for r in caplog.records if r.levelname == "ERROR"]
    assert any(str(sick.id) in m and "22P02" in m for m in errors), errors


def test_a_document_the_database_cannot_read_is_rejected_alone(rig: Rig) -> None:
    """A NUL character passes the contract's models but no jsonb holds it (22P05). Each document
    travels as its own text and becomes jsonb inside its own subtransaction, so the order that
    carries one is rejected alone, as when each document was its own parameter."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    good, later = (paid_order(rig, tablet, cashier, on(DAY), 2800) for _ in range(2))
    nul = paid_order(rig, tablet, cashier, on(DAY), 2800).model_copy(update={"note": "a\x00b"})

    answer = rig.push(tablet, orders=[good, nul, later])

    assert [(r.outcome, r.code) for r in answer.results] == [
        (PushOutcome.applied, None),
        (PushOutcome.rejected, PushRejection.invalid),
        (PushOutcome.applied, None),
    ]
    assert "22P05" in (answer.results[1].message or "")
    assert rig.stored(nul.id) is None
    assert found(rig, good.id)["status"] == found(rig, later.id)["status"] == "paid"


def test_a_42501_that_is_not_our_refusal_in_the_facts_fails_the_whole_push(
    rig: Rig, db_url: str
) -> None:
    """A grant lost in a deploy is not the order's fault, in the facts as in the write: the
    whole push fails, the orders written before it in the same call too, and nothing is kept."""
    tablet = rig.device()
    cashier = rig.person("cashier")
    orders = [paid_order(rig, tablet, cashier, on(DAY), 2800) for _ in range(3)]
    project = "app.pos_project_order(uuid, uuid, jsonb)"
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(f"revoke execute on function {project} from service_role")
    try:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            rig.push(tablet, orders=orders)
    finally:
        with psycopg.connect(db_url, autocommit=True) as admin:
            admin.execute(f"grant execute on function {project} to service_role")
    assert all(rig.stored(o.id) is None for o in orders)
    assert [r.outcome for r in rig.push(tablet, orders=orders).results] == [PushOutcome.applied] * 3
