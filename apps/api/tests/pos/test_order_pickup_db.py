"""#1649 (proposed, recommended default "para-cuando"): a take-out for later on the server
(migration 20261227110000). The document answers `pickup_at`, its clock `changed_at.pickup` and the
server's `pickup_due_at`, worked out from the push's clocks (a tablet ten minutes fast gets the same
fire time); a "Mandar ya" (`kitchen_fired`) is stored like any event; two tablets that change the
time end the same in either order of arrival. Every clock is fixed (`at(minutes)` from `T0`)."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at, proof_keys
from sales_rig import edited

from mermia_api.pos.push_apply import apply_push
from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_pos_core.pickup import fire_at, held_from_kitchen

pytestmark = pytest.mark.db

AHEAD = dt.timedelta(minutes=10)


def _push(rig: Rig, tablet: UUID, orders: list[p.Order], server: dt.datetime) -> PushResponse:
    """One push the server receives at `server` from a tablet whose clock reads `server + AHEAD`.
    The PIN sessions behind the orders go first (on the rig's own clocks)."""
    rig.push(tablet, sessions=rig._sessions_behind(tablet, orders), sent=server)
    request = PushRequest(
        device_id=tablet,
        location_id=rig.location_of(tablet),
        sent_at=server + AHEAD,
        orders=as_json(orders),
    )
    return apply_push(
        rig.conn,
        tablet,
        request,
        token_hash=rig.token_hashes.get(tablet, "0" * 64),
        received_at=server,
        proof_keys=proof_keys,
    )


def _takeout(rig: Rig, tablet: UUID, by: UUID) -> p.Order:
    check = uuid4()
    sent = rig.line(tablet, check, by, t=1).model_copy(update={"sent_at": at(1) + AHEAD})
    return rig.order(tablet, by, [sent], check=check, channel=p.OrderChannel.takeout)


def _pickup(order: p.Order, set_at: dt.datetime, pickup: dt.datetime | None) -> p.Order:
    clocks = order.changed_at.model_copy(update={"pickup": set_at})
    return edited(order, pickup_at=pickup, changed_at=clocks, updated_at=set_at)


def test_a_later_take_out_is_stored_on_the_servers_clock(rig: Rig) -> None:
    tablet, cashier = rig.device(), rig.person("cashier")
    # Set at server minute 2 ("30 min") on a tablet ten minutes fast.
    doc = _pickup(_takeout(rig, tablet, cashier), at(2) + AHEAD, at(32) + AHEAD)
    forged = doc.model_copy(update={"pickup_due_at": at(0)})  # never read

    answer = _push(rig, tablet, [forged], at(3))

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(doc.id)
    assert stored is not None
    assert stored.pickup_at == at(32) + AHEAD
    # TM-2153: a clock past the server's is moved back by the push's own gap (ten minutes)
    assert stored.changed_at.pickup == at(2)
    assert stored.pickup_due_at == at(32)
    assert fire_at(stored) == at(17)
    assert held_from_kitchen(stored, at(16)) and not held_from_kitchen(stored, at(17))


def test_mandar_ya_is_stored_and_fires_it(rig: Rig) -> None:
    tablet, cashier = rig.device(), rig.person("cashier")
    doc = _pickup(_takeout(rig, tablet, cashier), at(2) + AHEAD, at(32) + AHEAD)
    assert _push(rig, tablet, [doc], at(3)).results[0].outcome is PushOutcome.applied
    fired = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.kitchen_fired, at=at(5) + AHEAD, by=cashier,
        device_id=tablet,
    )  # fmt: skip
    again = edited(doc, events=[*doc.events, fired], updated_at=at(5) + AHEAD)

    answer = _push(rig, tablet, [again], at(5))

    assert answer.results[0].outcome is PushOutcome.merged, answer.results[0]
    stored = rig.stored(doc.id)
    assert stored is not None
    assert [e.kind for e in stored.events] == [p.OrderEventKind.kitchen_fired]
    assert stored.pickup_due_at == at(32)  # the same change: kept
    assert not held_from_kitchen(stored, at(5))
    assert p.SyncFlag.permission_missing not in stored.flags


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_tablets_changing_the_time_end_the_same_in_either_order(rig: Rig, first: str) -> None:
    a, b = rig.device(), rig.device()
    cashier = rig.person("cashier")
    base = _takeout(rig, a, cashier)
    assert _push(rig, a, [base], at(2)).results[0].outcome is PushOutcome.applied
    # A sets 30 minutes at minute 4; B sets 45 minutes at minute 6 (its clock later: it stands).
    push_a = (a, _pickup(base, at(4) + AHEAD, at(34) + AHEAD), at(7))
    push_b = (b, _pickup(base, at(6) + AHEAD, at(51) + AHEAD), at(8))
    for tablet, doc, server in [push_a, push_b] if first == "a" else [push_b, push_a]:
        answer = _push(rig, tablet, [doc], server)
        assert answer.results[0].outcome is not PushOutcome.rejected, answer.results[0]

    stored = rig.stored(base.id)
    assert stored is not None
    assert stored.pickup_at == at(51) + AHEAD
    assert stored.changed_at.pickup == at(6)  # on the server's clock (TM-2153)
    assert stored.pickup_due_at == at(51)
