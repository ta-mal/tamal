"""#1626 (contract v0.131.0, proposed, recommended default), in the database.

A tablet that did not know yet sends a dish the location marked agotado: the push stores the order
with the dish as sent, never refused, and flags it `sold_out_sent`. A dish sent before the mark,
and a dish of another location's mark, raise nothing.
"""

from collections.abc import Iterator
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig, at

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

pytestmark = pytest.mark.db

MARKED = at(30)  # a manager marked the rig's dish agotado at `here` half an hour in


@pytest.fixture
def sold_out(rig: Rig, db_url: str) -> Iterator[Rig]:
    """The rig's dish agotado at `here` since `MARKED`; put back as it was afterwards."""
    where = (rig.item, rig.here)
    with psycopg.connect(db_url, autocommit=True) as admin:
        held = admin.execute(
            "select is_available, availability_changed_at from public.menu_item_location"
            " where menu_item_id = %s and location_id = %s",
            where,
        ).fetchone()
        admin.execute("set session_replication_role = replica")  # keep our own instant
        try:
            admin.execute(
                """insert into public.menu_item_location
                     (tenant_id, location_id, menu_item_id, is_available, availability_changed_at)
                   values (%s, %s, %s, false, %s)
                   on conflict (tenant_id, menu_item_id, location_id)
                   do update set is_available = false, availability_changed_at = %s""",
                (rig.tenant, rig.here, rig.item, MARKED, MARKED),
            )
        finally:
            admin.execute("set session_replication_role = origin")
    rig.prove = True  # the PIN sessions behind every act: only the flag under test is raised
    try:
        yield rig
    finally:
        rig.prove = False
        with psycopg.connect(db_url, autocommit=True) as admin:
            admin.execute("set session_replication_role = replica")
            try:
                if held is None:
                    admin.execute(
                        "delete from public.menu_item_location"
                        " where menu_item_id = %s and location_id = %s",
                        where,
                    )
                else:
                    admin.execute(
                        "update public.menu_item_location set is_available = %s,"
                        " availability_changed_at = %s"
                        " where menu_item_id = %s and location_id = %s",
                        (held[0], held[1], *where),
                    )
            finally:
                admin.execute("set session_replication_role = origin")


def _sent_order(rig: Rig, device: UUID, minute: float) -> p.Order:
    waiter = rig.person("waiter")
    check = uuid4()
    line = rig.line(device, check, waiter, t=minute - 5).model_copy(
        update={"sent_at": at(minute), "round_id": uuid4()}
    )
    return rig.order(device, waiter, [line], check=check, t=minute)


def test_a_dish_sent_after_it_ran_out_is_stored_as_sent_and_flagged(sold_out: Rig) -> None:
    rig = sold_out
    tablet = rig.device()
    late, early = _sent_order(rig, tablet, 60), _sent_order(rig, tablet, 10)
    answer = rig.push(tablet, orders=[late, early], sent=at(61))
    got = {r.id: (r.outcome.value, list(r.flags)) for r in answer.results}
    assert all(isinstance(r, PushResult) for r in answer.results)
    assert got[late.id] == ("applied", ["sold_out_sent"]), answer
    assert got[early.id] == ("applied", []), answer
    held = rig.stored(late.id)
    assert held is not None and held.flags == [p.SyncFlag.sold_out_sent]
    assert [(x.id, x.sent_at) for x in held.lines] == [(late.lines[0].id, at(60))]


def test_a_mark_at_another_location_raises_nothing(sold_out: Rig) -> None:
    rig = sold_out
    elsewhere = rig.device(rig.there)
    order = _sent_order(rig, elsewhere, 60).model_copy(update={"location_id": rig.there})
    answer = rig.push(elsewhere, orders=[order], sent=at(61))
    (result,) = answer.results
    # (its waiter works at `here` only, which other flags may say; this one is about the dish)
    assert result.outcome.value == "applied" and "sold_out_sent" not in result.flags, answer
