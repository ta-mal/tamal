"""TM-162 review round 2: what one document breaks drops that document alone, with a reason that
says what happened; what breaks the whole push writes nothing; and the server, not the body,
decides whose a new fact is.
"""

import datetime as dt
import json
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import T0, Rig, at, proof_keys

from mermia_api.pos import push_apply, push_store
from mermia_api.pos.push_store import PushDevice
from tamal_contracts import pos as p
from tamal_contracts.sync import (
    MAX_DOCUMENT_BYTES,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResponse,
    as_json,
)
from tamal_pos_core import UNCHECKED

pytestmark = pytest.mark.db


def answers(response: PushResponse) -> list[tuple[PushOutcome, PushRejection | None]]:
    return [(r.outcome, r.code) for r in response.results]


@contextmanager
def refusing(db_url: str, sql: str, *, function: str | None = None) -> Iterator[None]:
    """A database rule that refuses some orders, for the length of one test."""
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(sql)
    try:
        yield
    finally:
        with psycopg.connect(db_url, autocommit=True) as admin:
            admin.execute(
                "alter table public.pos_order drop constraint if exists push_test_refuses"
            )
            admin.execute("drop trigger if exists push_test_refuses on public.pos_order")
            if function is not None:
                admin.execute(f"drop function if exists public.{function}()")


def test_an_integrity_error_rejects_that_document_alone_and_says_which_rule(
    rig: Rig, db_url: str
) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    good, bad = rig.order(tablet, waiter), rig.order(tablet, waiter, note="rechazar")
    rule = (
        "alter table public.pos_order add constraint push_test_refuses"
        " check (note is distinct from 'rechazar') not valid"
    )
    with refusing(db_url, rule):
        answer = rig.push(tablet, orders=[bad, good])

    assert answers(answer) == [
        (PushOutcome.rejected, PushRejection.invalid),
        (PushOutcome.applied, None),
    ]
    message = answer.results[0].message
    assert message is not None and "push_test_refuses" in message
    assert message != push_apply._CLASH and "rechazar" not in message
    assert rig.stored(bad.id) is None and rig.stored(good.id) is not None


def test_a_refused_change_rejects_that_document_alone(rig: Rig, db_url: str) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    good, bad = rig.order(tablet, waiter), rig.order(tablet, waiter, note="prohibido")
    trigger = """
        create function public.push_test_refuses() returns trigger language plpgsql as $$
        begin
          if new.note = 'prohibido' then
            raise exception 'pos_order.note cannot change once written'
              using errcode = '42501', constraint = 'pos_document_refused';
          end if;
          return new;
        end $$;
        create trigger push_test_refuses before insert on public.pos_order
          for each row execute function public.push_test_refuses();
        grant execute on function public.push_test_refuses() to service_role;
    """
    with refusing(db_url, trigger, function="push_test_refuses"):
        answer = rig.push(tablet, orders=[good, bad])

    assert answers(answer) == [
        (PushOutcome.applied, None),
        (PushOutcome.rejected, PushRejection.invalid),
    ]
    assert answer.results[1].message == (
        "the server refused the change: pos_order.note cannot change once written"
    )
    assert rig.stored(good.id) is not None and rig.stored(bad.id) is None


def test_a_42501_that_is_not_our_refusal_fails_the_whole_push(rig: Rig, db_url: str) -> None:
    """A grant lost in a deploy answers 42501 too. It is not the document's fault: nothing is
    kept and the tablets send the push again once it is fixed."""
    tablet = rig.device()
    waiter = rig.person("waiter")
    order = rig.order(tablet, waiter)
    write = "app.pos_push_write_order(uuid, jsonb)"
    with psycopg.connect(db_url, autocommit=True) as admin:
        admin.execute(f"revoke execute on function {write} from service_role")
    try:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            rig.push(tablet, orders=[order])
    finally:
        with psycopg.connect(db_url, autocommit=True) as admin:
            admin.execute(f"grant execute on function {write} to service_role")
    assert rig.stored(order.id) is None
    assert rig.push(tablet, orders=[order]).results[0].outcome is PushOutcome.applied


def test_the_lock_limit_is_shorter_than_the_statement_limit() -> None:
    """The wait for the location's lock is inside one statement, which the statement limit also
    counts: a longer lock limit would never fire."""

    def seconds(text: str) -> float:
        return float(text[:-1]) if text.endswith("s") else float(text[:-2]) / 1000

    assert seconds(push_apply.LOCK_TIMEOUT) < seconds(push_apply.STATEMENT_TIMEOUT)


def test_a_busy_location_answers_lock_not_available_not_query_cancelled(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The real limits in the same order, scaled down so the test is quick."""
    tablet = rig.device()
    order = rig.order(tablet, rig.person("waiter"))
    monkeypatch.setattr(push_apply, "STATEMENT_TIMEOUT", "1500ms")
    monkeypatch.setattr(push_apply, "LOCK_TIMEOUT", "500ms")
    with psycopg.connect(db_url) as holder:
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        with pytest.raises(psycopg.errors.LockNotAvailable):
            rig.push(tablet, orders=[order])
        holder.rollback()
    assert rig.stored(order.id) is None


def test_a_stored_document_outside_the_limits_answers_out_of_range(rig: Rig, db_url: str) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    old = rig.order(tablet, waiter)
    rig.push(tablet, orders=[old])
    with psycopg.connect(db_url, autocommit=True) as admin:  # stored before a limit existed
        admin.execute(
            """update public.pos_order set discount = '{"antiguo": true}' where id = %s""",
            (old.id,),
        )
    fine = rig.order(tablet, waiter)

    answer = rig.push(tablet, orders=[old, fine])

    assert answers(answer) == [
        (PushOutcome.rejected, PushRejection.out_of_range),
        (PushOutcome.applied, None),
    ]
    kept = rig.count(
        "select count(*) from public.pos_order where id = %s and discount ? 'antiguo'", old.id
    )
    assert kept == 1, "kept as it is"


def test_a_lock_that_does_not_come_fails_the_whole_push_and_writes_nothing(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    order = rig.order(tablet, waiter)
    monkeypatch.setattr(push_apply, "LOCK_TIMEOUT", "200ms")
    with psycopg.connect(db_url) as holder:
        holder.execute("select app.lock_sync(%s, %s)", (rig.tenant, rig.here))
        with pytest.raises(psycopg.errors.LockNotAvailable):
            rig.push(tablet, orders=[order])
        holder.rollback()
    assert rig.stored(order.id) is None
    assert rig.push(tablet, orders=[order]).results[0].outcome is PushOutcome.applied


def test_unchecked_identities_are_refused(rig: Rig) -> None:
    tablet = rig.device()
    order = rig.order(tablet, rig.person("waiter"))

    def unchecked(device: PushDevice, sealed: Mapping[UUID, bytes]) -> Any:
        return UNCHECKED

    request = PushRequest(
        device_id=tablet, location_id=rig.here, sent_at=T0, orders=as_json([order])
    )
    hashed = rig.token_hashes[tablet]
    with pytest.raises(TypeError, match="UNCHECKED"):
        push_apply.apply_push(
            rig.conn, tablet, request, token_hash=hashed, received_at=T0, proof_keys=unchecked
        )
    assert rig.stored(order.id) is None
    # the test stand-in that answers keys is taken
    answer = push_apply.apply_push(
        rig.conn, tablet, request, token_hash=hashed, received_at=T0, proof_keys=proof_keys
    )
    assert answer.results[0].outcome is PushOutcome.applied


def test_an_un_pairing_during_the_push_waits_for_it(
    rig: Rig, db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TM-159: the push holds its device's row (`for share`), so an un-pairing made while it runs
    waits for it to commit and what it stored arrived before the device was un-paired. (Before
    TM-159 the un-pairing went through and the write refused the rest as revoked; with the lock
    that cannot happen, and the `NoDataFound` branch in `push_apply` is defensive code no test
    reaches.)"""
    tablet = rig.device()
    order = rig.order(tablet, rig.person("waiter"))
    write_all = push_store.write_all
    held_back: list[str] = []

    def un_paired_meanwhile(
        conn: push_store.Conn, device_id: UUID, tenant_id: UUID, items: Any
    ) -> list[push_store.Written]:
        with psycopg.connect(db_url, autocommit=True) as admin:
            admin.execute("set lock_timeout = '500ms'")
            try:
                admin.execute("update public.pos_device set revoked_at = now() where id = %s",
                              (device_id,))  # fmt: skip
            except psycopg.errors.LockNotAvailable as exc:
                held_back.append(str(exc.sqlstate))
        return write_all(conn, device_id, tenant_id, items)

    monkeypatch.setattr(push_store, "write_all", un_paired_meanwhile)
    answer = rig.push(tablet, orders=[order])
    assert held_back == ["55P03"], "the un-pairing waited for the push"
    assert answer.results[0].outcome is PushOutcome.applied
    assert rig.stored(order.id) is not None
    assert rig.count("select count(*) from public.pos_device where id = %s and revoked_at is null",
                     tablet) == 1  # fmt: skip


def test_new_facts_are_the_pushing_devices_whatever_the_body_says(rig: Rig) -> None:
    owner, other = rig.device(), rig.device()
    cashier = rig.person("cashier")
    rig.push(owner, sessions=[rig.session(owner, cashier, at(-40))])
    rig.push(other, sessions=[rig.session(other, cashier, at(-40))])
    shift = p.Shift(
        id=uuid4(), location_id=rig.here, device_id=owner, business_date=T0.date(),
        opened_at=at(-30), opened_by=cashier, opening_float=0, status=p.ShiftStatus.closed,
        close=p.ShiftClose(at=at(10), by=cashier, counted_cash=0, expected_cash=0, difference=0),
        updated_at=at(10),
    )  # fmt: skip
    rig.push(owner, shifts=[shift])
    # the other tablet takes cash after the count and says it was the shift's own device
    check = uuid4()
    order = rig.order(owner, cashier, [rig.line(owner, check, cashier)], check=check)
    payment = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash,
        amount=order.totals.total, created_at=at(5), created_by=cashier, device_id=owner,
    )  # fmt: skip
    order = rig.order(owner, cashier, order.lines, check=check, payments=[payment],
                      id=order.id, folio=order.folio)  # fmt: skip

    answer = rig.push(other, orders=[order], sent=at(20))

    assert answer.results[0].outcome is PushOutcome.applied
    assert p.SyncFlag.shift_closed in answer.results[0].flags
    stored = rig.stored(order.id)
    assert stored is not None
    assert stored.device_id == other
    assert {x.device_id for x in stored.lines} | {x.device_id for x in stored.payments} == {other}
    assert stored.flags == answer.results[0].flags


def test_a_payment_into_another_locations_shift_is_stored(rig: Rig) -> None:
    here, far = rig.device(), rig.device(rig.there)
    cashier = rig.person("cashier")
    far_shift = p.Shift(
        id=uuid4(), location_id=rig.there, device_id=far, business_date=T0.date(),
        opened_at=T0, opened_by=cashier, opening_float=0, status=p.ShiftStatus.open,
        updated_at=T0,
    )  # fmt: skip
    rig.push(far, shifts=[far_shift])
    check = uuid4()
    order = rig.order(here, cashier, [rig.line(here, check, cashier)], check=check)
    payment = p.Payment(
        id=uuid4(), check_id=check, shift_id=far_shift.id, method=p.PaymentMethod.cash,
        amount=order.totals.total, created_at=at(5), created_by=cashier, device_id=here,
    )  # fmt: skip
    order = rig.order(here, cashier, order.lines, check=check, payments=[payment],
                      id=order.id, folio=order.folio)  # fmt: skip

    # the contract never refuses a sale for it (03 section 5.2); see DECISION in the handoff
    assert rig.push(here, orders=[order]).results[0].outcome is PushOutcome.applied
    assert rig.count(
        "select count(*) from public.pos_payment where shift_id = %s and location_id = %s",
        far_shift.id, rig.there,
    ) == 0  # fmt: skip


def test_an_order_that_would_grow_past_one_document_is_refused(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("waiter")
    rig.push(tablet, sessions=[rig.session(tablet, waiter, at(-1))])
    check = uuid4()

    def lines(n: int, t0: float) -> list[p.OrderLine]:
        return [rig.line(tablet, check, waiter, t=t0 + i / 1000) for i in range(n)]

    # two thirds of a document each: either fits alone, both together do not
    one = len(json.dumps(lines(1, 0)[0].model_dump(mode="json")))
    n = MAX_DOCUMENT_BYTES * 2 // 3 // one
    first = rig.order(tablet, waiter, lines(n, 0), check=check)
    assert rig.push(tablet, orders=[first]).results[0].outcome is PushOutcome.applied
    more = rig.order(tablet, waiter, lines(n, 1), check=check, id=first.id,
                     folio=first.folio, updated_at=at(2))  # fmt: skip

    answer = rig.push(tablet, orders=[more])

    assert answers(answer) == [(PushOutcome.rejected, PushRejection.out_of_range)]
    stored = rig.stored(first.id)
    assert stored is not None and len(stored.lines) == n


def test_the_calendar_bounds(rig: Rig) -> None:
    """#1009: a sale is never refused for its device's clock. Before 1970 or from 2200 on it is
    stored at the edge of the calendar and flagged `clock_skew`."""
    tablet = rig.device()
    waiter = rig.person("waiter")
    edge = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
    early = rig.order(tablet, waiter, opened_at=edge, updated_at=edge)
    late = rig.order(tablet, waiter, updated_at=dt.datetime(2200, 1, 1, tzinfo=dt.UTC))
    ancient = rig.order(tablet, waiter, updated_at=dt.datetime(1, 1, 1, tzinfo=dt.UTC))
    answer = rig.push(tablet, orders=[early, late, ancient])
    assert answers(answer) == [(PushOutcome.applied, None)] * 3
    assert all(p.SyncFlag.clock_skew in r.flags for r in answer.results)
    stored = rig.stored(late.id)
    assert stored is not None and stored.updated_at == dt.datetime(
        2199, 12, 31, 23, 59, 59, 999999, tzinfo=dt.UTC
    )
    assert p.SyncFlag.clock_skew in stored.flags
    held = rig.stored(ancient.id)
    assert held is not None and held.updated_at == edge
