"""TM-2138 (proposed, recommended default, waiter loop r126): a dish of a take-out still held from
the kitchen is taken back with no manager's PIN, judged by the server's own receipts
(`app.pos_push_hold_receipts`, migration 20261230120000), never the tablet's clock.

The tablets' stamps are the rig's fixed ones (`at(minutes)`); the server's clock is the database's
own now, as in production. A void is judged on the stamp the database puts on it (the
transaction's `now()`, `PushContext.receipts_at`), not on the push's `received_at`."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at, proof_keys
from sales_rig import edited

from mermia_api.pos import push_store
from mermia_api.pos.push_apply import apply_push
from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_pos_core.pickup import held_from_kitchen

pytestmark = pytest.mark.db

MIN = dt.timedelta(minutes=1)


def _db_now(rig: Rig) -> dt.datetime:
    row = rig.conn.execute("select clock_timestamp()").fetchone()
    rig.conn.rollback()
    assert row is not None
    stamp: dt.datetime = row[0]
    return stamp


def _push(
    rig: Rig, tablet: UUID, orders: list[p.Order], sent: dt.datetime, server: dt.datetime
) -> PushResponse:
    """One push the tablet sent at `sent` (its clock) and the server received at `server`."""
    rig.push(tablet, sessions=rig._sessions_behind(tablet, orders), sent=sent)
    request = PushRequest(
        device_id=tablet, location_id=rig.location_of(tablet), sent_at=sent, orders=as_json(orders)
    )
    return apply_push(
        rig.conn,
        tablet,
        request,
        token_hash=rig.token_hashes.get(tablet, "0" * 64),
        received_at=server,
        proof_keys=proof_keys,
    )


def _held_takeout(rig: Rig, tablet: UUID, waiter: UUID, server: dt.datetime) -> p.Order:
    """Sent at tablet minute 1 with "30 min" set at minute 2, received at `server`: it fires
    about 15 minutes after `server` on the server's clock."""
    check = uuid4()
    dish = rig.line(tablet, check, waiter, t=1).model_copy(update={"sent_at": at(1)})
    doc = rig.order(tablet, waiter, [dish], check=check, channel=p.OrderChannel.takeout)
    clocks = doc.changed_at.model_copy(update={"pickup": at(2)})
    doc = edited(doc, pickup_at=at(32), changed_at=clocks, updated_at=at(2))
    answer = _push(rig, tablet, [doc], at(2), server)
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(doc.id)
    assert stored is not None and held_from_kitchen(stored, server + 14 * MIN)
    return stored


def _void(doc: p.Order, by: UUID, t: float) -> p.Order:
    off = p.LineVoid(at=at(t), by=by, reason_code="wrong_item", was_prepared=False)
    lines = [doc.lines[0].model_copy(update={"void": off})]
    return edited(doc, lines=lines, updated_at=at(t))


def test_a_held_void_with_no_pin_stays_clean_after_the_fire_time(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    now = _db_now(rig)
    stored = _held_takeout(rig, tablet, waiter, now)

    taken = _void(stored, waiter, 4)
    _push(rig, tablet, [taken], at(4), now + 2 * MIN)
    kept = rig.stored(stored.id)
    assert kept is not None and p.SyncFlag.permission_missing not in kept.flags

    # A later push, long after the fire time, judges the void by its stored receipt.
    voids, _ = push_store.load_hold_receipts(rig.conn, tablet, [stored.id])
    rig.conn.rollback()
    assert set(voids) == {stored.lines[0].id}
    later = edited(kept, note="pasa a las 3", updated_at=at(40))
    _push(rig, tablet, [later], at(40), now + 40 * MIN)
    again = rig.stored(stored.id)
    assert again is not None and p.SyncFlag.permission_missing not in again.flags


def test_a_void_the_server_receives_after_the_fire_time_is_held_for_a_manager(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    now = _db_now(rig)
    # The time was set by a push received 20 minutes ago: it fired 5 minutes ago. The database
    # stamps the void with its own now (`receipts_at`), whatever the push's `received_at` says.
    stored = _held_takeout(rig, tablet, waiter, now - 20 * MIN)
    # The tablet's stamp says minute 4 (it thought the order was still held).
    taken = _void(stored, waiter, 4)
    answer = _push(rig, tablet, [taken], at(4), now - 10 * MIN)
    assert answer.results[0].outcome is not PushOutcome.rejected  # stored, never refused
    late = rig.stored(stored.id)
    assert late is not None and late.lines[0].void is not None
    assert p.SyncFlag.permission_missing in late.flags
