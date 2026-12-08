"""#293 round 3, against the database (contract 03 v0.8, section 5.1 rule 6).

A paired tablet that pushes one shift many times with many fake closes keeps only its first and
its latest close in `received`, so the honest close of another tablet is stored, shown and the
shift held, whichever arrives first. `app.pos_push_write_shift` refuses a `received` that keeps
more than that from one tablet, or drops a tablet's first value.
"""

import json
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig, at
from test_shift_conflict_db import closed, opened, stored_shift, tablets

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag

pytestmark = pytest.mark.db
__all__ = ["tablets"]  # the fixture, shared with test_shift_conflict_db

FLOOD = 25
HONEST = 100500


def push(rig: Rig, device: UUID, shift: p.Shift, minute: float) -> list[SyncFlag]:
    """One push, received at its own server instant (`sent`), after every instant pushed."""
    (result,) = rig.push(device, shifts=[shift], sent=at(minute)).results
    return result.flags


def flood(rig: Rig, device: UUID, shift: p.Shift, by: UUID, first_minute: float) -> None:
    for n in range(FLOOD):
        push(rig, device, closed(shift, -10 + n / 10, by, n), first_minute + n)


def counts_by(shift: p.Shift, device: UUID) -> list[int]:
    return [r.close.counted_cash for r in shift.received if r.close and r.device_id == device]


@pytest.mark.parametrize("honest_first", [True, False], ids=["honest-first", "hostile-first"])
def test_a_flood_of_fake_closes_cannot_push_out_the_honest_close(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID], honest_first: bool
) -> None:
    owner_tablet, other_tablet, cashier, other = tablets
    shift = opened(uuid4(), owner_tablet, cashier, 100000, rig)
    push(rig, owner_tablet, shift, 70)
    honest = closed(shift, 60, cashier, HONEST)
    if honest_first:
        push(rig, owner_tablet, honest, 71)
        flood(rig, other_tablet, shift, other, 72)
    else:
        flood(rig, other_tablet, shift, other, 72)
        assert SyncFlag.sync_conflict in push(rig, owner_tablet, honest, 72 + FLOOD)

    kept = stored_shift(rig, shift.id)
    assert SyncFlag.sync_conflict in kept.flags
    assert counts_by(kept, owner_tablet) == [HONEST]
    assert counts_by(kept, other_tablet) == [0, FLOOD - 1]  # its first and its latest


def test_the_write_refuses_more_than_a_first_and_a_latest_per_tablet_or_a_dropped_first(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, other_tablet, cashier, other = tablets
    shift = opened(uuid4(), owner_tablet, cashier, 100000, rig)
    push(rig, owner_tablet, shift, 70)
    flood(rig, other_tablet, shift, other, 71)
    kept = stored_shift(rig, shift.id)
    document = json.loads(kept.model_dump_json())
    fakes = [r for r in document["received"] if r["close"]]
    assert len(fakes) == p.SHIFT_RECEIVED_PER_DEVICE

    third = {**fakes[-1], "received_at": at(200).isoformat()}
    third["close"] = {**third["close"], "counted_cash": 7}
    dropped_first = [r for r in document["received"] if r is not fakes[0]] + [third]
    for received in ([*document["received"], third], dropped_first):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            rig.conn.execute(
                "select app.pos_push_write_shift(%s, %s::jsonb)",
                (owner_tablet, json.dumps({**document, "received": received})),
            )
        rig.conn.rollback()
    assert stored_shift(rig, shift.id) == kept
