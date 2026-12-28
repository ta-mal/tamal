"""#1837 (contract v0.245.0, proposed, "ultima-llamada") through the real push, in the database.

Once the location's kitchen reads closed by the server's clock as the push arrives (`received_at`,
here the push's `sent`), a dish for a kitchen station that the server first learns was sent is
stored as sent, never refused, and flags the order `kitchen_closed_sent`, whatever the tablet's
clock says (an offline dish sent before the close included). A bar's dish still goes; a proven
`kitchen_closed_allowed` of a manager who holds `pos.sold_out` lets its dish through, one of a
person without it does not; a last call reads closed once its minutes have passed.
"""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig, at, verifier_key
from test_kitchen_close_db_1837 import Admin, kitchen, stand

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.kitchen import KitchenState
from tamal_pos_core.kitchen import KitchenMark

pytestmark = pytest.mark.db
__all__ = ["kitchen"]  # the fixture, shared with the database tests

CLOSED = KitchenMark(KitchenState.closed, at(30))  # "Cerrar cocina" half an hour in


@pytest.fixture
def proving(rig: Rig, kitchen: Admin) -> Iterator[Rig]:
    rig.prove = True  # the PIN sessions behind every act: only the flag under test is raised
    try:
        yield rig
    finally:
        rig.prove = False


@pytest.fixture
def bar(rig: Rig, db_url: str) -> Iterator[UUID]:
    """A bar station of the rig's location (the seed's, else one made and removed here)."""
    with psycopg.connect(db_url, autocommit=True) as admin:
        row = admin.execute(
            "select id from public.prep_station where tenant_id = %s and location_id = %s"
            " and kind = 'bar' order by id limit 1",
            (rig.tenant, rig.here),
        ).fetchone()
        if row is not None:
            yield row[0]
            return
        made = uuid4()
        admin.execute(
            "insert into public.prep_station (id, tenant_id, location_id, name, kind)"
            " values (%s, %s, %s, 'Barra 1837', 'bar')",
            (made, rig.tenant, rig.here),
        )
        try:
            yield made
        finally:
            admin.execute("set session_replication_role = replica")
            try:
                admin.execute("delete from public.sync_change where entity_id = %s", (made,))
                admin.execute("delete from public.prep_station where id = %s", (made,))
            finally:
                admin.execute("set session_replication_role = origin")


def _sent(rig: Rig, device: UUID, waiter: UUID, minute: float, **line: Any) -> p.Order:
    """An order whose one dish the tablet sent at `minute` (its own clock)."""
    check = uuid4()
    dish = rig.line(device, check, waiter, t=minute - 5).model_copy(
        update={"sent_at": at(minute), "round_id": uuid4(), **line}
    )
    return rig.order(device, waiter, [dish], check=check, t=minute)


def _allowed(rig: Rig, device: UUID, order: p.Order, manager: UUID, minute: float) -> p.Order:
    """ "Enviar" past the closed kitchen with `manager`'s PIN: the proof signs the event, its
    order, its cycle (`data.cycle`) and the dishes it lets through (`data.line_ids`)."""
    event_id, when = uuid4(), at(minute)
    message = pin.kitchen_allowed_authorization_message(
        manager,
        device,
        event_id,
        when,
        order_id=order.id,
        cycle=0,
        line_ids=[x.id for x in order.lines],
    )
    proof = pin.prove(
        pin.proof_key(verifier_key(rig.salts[device]), rig.pin_keys[manager]), message
    )
    event = p.OrderEvent(
        id=event_id,
        kind=p.OrderEventKind.kitchen_closed_allowed,
        at=when,
        by=order.opened_by,
        device_id=device,
        authorized_by=manager,
        authorization_proof=proof,
        data={"line_ids": [str(x.id) for x in order.lines], "cycle": 0},
    )
    return order.model_copy(update={"events": [event]})


def _flags(rig: Rig, device: UUID, order: p.Order, minute: float) -> list[str]:
    (result,) = rig.push(device, orders=[order], sent=at(minute)).results
    assert result.outcome.value == "applied", result
    return [flag.value for flag in result.flags]


def test_a_dish_sent_offline_before_the_close_that_arrives_after_it_is_stored_and_flagged(
    proving: Rig, kitchen: Admin
) -> None:
    rig = proving
    tablet, waiter = rig.device(), rig.person("waiter")
    stand(kitchen, rig, CLOSED)
    late = _sent(rig, tablet, waiter, 20)  # sent at 20 by the tablet's clock, offline
    assert _flags(rig, tablet, late, 40) == ["kitchen_closed_sent"]
    held = rig.stored(late.id)
    assert held is not None and held.flags == [p.SyncFlag.kitchen_closed_sent]
    assert [(x.id, x.sent_at) for x in held.lines] == [(late.lines[0].id, at(20))]


def test_a_dish_the_server_held_as_sent_before_the_close_raises_nothing(
    proving: Rig, kitchen: Admin
) -> None:
    rig = proving
    tablet, waiter = rig.device(), rig.person("waiter")
    early = _sent(rig, tablet, waiter, 10)
    assert _flags(rig, tablet, early, 12) == []
    stand(kitchen, rig, CLOSED)
    (again,) = rig.push(tablet, orders=[early], sent=at(40)).results
    assert "kitchen_closed_sent" not in [f.value for f in again.flags], again


def test_a_bar_dish_still_goes(proving: Rig, kitchen: Admin, bar: UUID) -> None:
    rig = proving
    tablet, waiter = rig.device(), rig.person("waiter")
    stand(kitchen, rig, CLOSED)
    drink = _sent(rig, tablet, waiter, 35, station_id=bar)
    assert _flags(rig, tablet, drink, 40) == []


def test_a_proven_managers_allowance_lets_its_dish_through(proving: Rig, kitchen: Admin) -> None:
    rig = proving
    tablet, waiter, manager = rig.device(), rig.person("waiter"), rig.person("manager")
    stand(kitchen, rig, CLOSED)
    allowed = _allowed(rig, tablet, _sent(rig, tablet, waiter, 35), manager, 35)
    assert _flags(rig, tablet, allowed, 40) == []
    held = rig.stored(allowed.id)
    assert held is not None and [e.unproven for e in held.events] == [False]


def test_an_allowance_by_someone_without_pos_sold_out_lets_nothing_through(
    proving: Rig, kitchen: Admin
) -> None:
    rig = proving
    tablet, waiter, cashier = rig.device(), rig.person("waiter"), rig.person("cashier")
    stand(kitchen, rig, CLOSED)
    allowed = _allowed(rig, tablet, _sent(rig, tablet, waiter, 35), cashier, 35)
    assert "kitchen_closed_sent" in _flags(rig, tablet, allowed, 40)
    held = rig.stored(allowed.id)
    assert held is not None and [e.unproven for e in held.events] == [True]


@pytest.mark.parametrize(("ago", "flagged"), [(16, True), (0, False)])
def test_a_last_call_reads_closed_once_its_minutes_pass_on_the_servers_clock(
    proving: Rig, kitchen: Admin, ago: int, flagged: bool
) -> None:
    """A last call of 15 minutes stamped 16 minutes before the push arrives: closed; stamped as
    it arrives: still taking dishes."""
    rig = proving
    tablet, waiter = rig.device(), rig.person("waiter")
    stand(kitchen, rig, KitchenMark(KitchenState.last_call, at(60 - ago), 15))
    flags = _flags(rig, tablet, _sent(rig, tablet, waiter, 59), 60)
    assert ("kitchen_closed_sent" in flags) is flagged, flags
