"""#368, against the database (contract 03 v0.12, section 5.9): re-picking what stands.

A held shift lists the float and count that stand: after an earlier clearance, the resolution's.
When a tablet's new value holds it again, a person who keeps what stands sends those values back.
`app.pos_shift_clear_conflict` takes them as sent, with no new reason, and keeps the earlier
`resolved_reason` while a value it justified still stands. A value no device sent and no
clearance picked still needs a reason; a pick of device-sent values only keeps no reason.
"""

from uuid import UUID, uuid4

import pytest
from pairing_rig import MANAGER, OWNER
from push_rig import Rig
from test_shift_clear_db import audits, clear, held_open_shift, seq_of
from test_shift_conflict_db import SENT, closed, opened, pushed, stored_shift, tablets

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag

pytestmark = pytest.mark.db
__all__ = ["tablets"]  # the fixture, shared with test_shift_conflict_db

CONFLICT = SyncFlag.sync_conflict
WHY = "Faltaba un billete"


def hold_again(rig: Rig, device: UUID, document: p.Shift) -> None:
    rig.push(device, shifts=[document], sent=SENT)
    assert CONFLICT in stored_shift(rig, document.id).flags


def resolution(rig: Rig, shift_id: UUID) -> p.ShiftResolution:
    kept = stored_shift(rig, shift_id).resolution
    assert kept is not None
    return kept


def test_re_picking_a_typed_float_needs_no_new_reason_and_keeps_the_earlier_one(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, other_tablet, cashier, _ = tablets
    shift = held_open_shift(rig, owner_tablet, other_tablet, cashier)  # 1,000.00 and 0.01
    typed = clear(rig, shift.id, seq_of(rig, shift.id), opening_float=99000, counted_cash=None,
                  reason=WHY)  # fmt: skip
    assert typed.code == "cleared"
    assert (resolution(rig, shift.id).opening_float, resolution(rig, shift.id).reason) == (
        99000,
        WHY,
    )

    # the other tablet sends yet another float: held again, 990.00 still stands
    hold_again(rig, other_tablet, shift.model_copy(update={"opening_float": 2}))
    seq = seq_of(rig, shift.id)
    # an amount nobody sent nor picked still needs a reason
    assert clear(rig, shift.id, seq, opening_float=98000, counted_cash=None).code == (
        "reason_needed"
    )
    # keeping what stands needs none, and the record still says why
    again = clear(rig, shift.id, seq, MANAGER, opening_float=99000, counted_cash=None)
    assert again.code == "cleared"
    kept = resolution(rig, shift.id)
    assert (kept.opening_float, kept.reason) == (99000, WHY)
    # #417: the latest person is the manager, the reason is still the owner's
    assert (kept.by, kept.reason_by) == (MANAGER, OWNER)
    before, after = audits(rig, shift.id, "pos_shift.conflict_cleared")[-1]
    assert (after["reason"], after["sent_by_a_device"], after["stands_from_resolution"]) == (
        WHY,
        False,
        True,
    )
    assert after["reason_kept"] is True
    # who wrote the kept reason stays on record
    assert (before["resolved_reason"], before["resolved_by"]) == (WHY, str(OWNER))
    assert (after["reason_by"], before["resolved_reason_by"]) == (str(OWNER), str(OWNER))
    assert after["stands_without_reason"] is False
    assert CONFLICT not in stored_shift(rig, shift.id).flags

    # a second keep, by the manager again: the author is still the owner, found without walking back
    hold_again(rig, other_tablet, shift.model_copy(update={"opening_float": 4}))
    third = clear(rig, shift.id, seq_of(rig, shift.id), MANAGER, opening_float=99000,
                  counted_cash=None)  # fmt: skip
    assert third.code == "cleared"
    assert resolution(rig, shift.id).reason_by == OWNER

    # held a third time, the person picks the float a tablet sent: the earlier reason goes
    hold_again(rig, other_tablet, shift.model_copy(update={"opening_float": 3}))
    picked = clear(rig, shift.id, seq_of(rig, shift.id), opening_float=100000, counted_cash=None)
    assert picked.code == "cleared"
    assert (resolution(rig, shift.id).opening_float, resolution(rig, shift.id).reason) == (
        100000,
        None,
    )
    after = audits(rig, shift.id, "pos_shift.conflict_cleared")[-1][1]
    assert (after["reason"], after["sent_by_a_device"], after["stands_from_resolution"]) == (
        None,
        True,
        False,
    )
    assert after["reason_kept"] is False
    assert (after["reason_by"], resolution(rig, shift.id).reason_by) == (None, None)

    # a typed value names its author, whoever clears
    hold_again(rig, other_tablet, shift.model_copy(update={"opening_float": 5}))
    typed = clear(rig, shift.id, seq_of(rig, shift.id), MANAGER, opening_float=95000,
                  counted_cash=None, reason="Otro conteo")  # fmt: skip
    assert typed.code == "cleared"
    assert resolution(rig, shift.id).reason_by == MANAGER


def test_a_value_only_a_pushed_out_device_pick_has_stands_with_no_reason_on_record(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, other_tablet, cashier, _ = tablets
    shift = held_open_shift(rig, owner_tablet, other_tablet, cashier)  # 1,000.00 and 0.01
    # the person picks the other tablet's 0.01 (a device pick: no reason)
    assert clear(rig, shift.id, seq_of(rig, shift.id), opening_float=1,
                 counted_cash=None).code == "cleared"  # fmt: skip
    # that value is no longer in `received` (pushed out since) and the shift is held again:
    # simulate it by emptying `received` and setting the flag
    rig.conn.execute(
        "update public.pos_shift set flags = flags || array['sync_conflict'], "
        "received = '[]'::jsonb, change_seq = change_seq + 1 where id = %s",
        (shift.id,),
    )
    rig.conn.commit()
    again = clear(rig, shift.id, seq_of(rig, shift.id), opening_float=1, counted_cash=None)
    assert again.code == "cleared"
    assert (resolution(rig, shift.id).reason, resolution(rig, shift.id).reason_by) == (None, None)
    after = audits(rig, shift.id, "pos_shift.conflict_cleared")[-1][1]
    assert (after["stands_from_resolution"], after["stands_without_reason"]) == (True, True)


def test_re_picking_a_typed_count_needs_no_new_reason(
    rig: Rig, tablets: tuple[UUID, UUID, UUID, UUID]
) -> None:
    owner_tablet, other_tablet, cashier, other = tablets
    shift = closed(opened(uuid4(), owner_tablet, cashier, 100000, rig), 60, cashier, 100500)
    assert pushed(rig, owner_tablet, shift) == ("applied", [])
    hold_again(rig, other_tablet, closed(shift, 61, other, 0))
    typed = clear(rig, shift.id, seq_of(rig, shift.id), opening_float=100000,
                  counted_cash=100700, reason="Recontado a mano")  # fmt: skip
    assert typed.code == "cleared"

    hold_again(rig, other_tablet, closed(shift, 62, other, 7))
    seq = seq_of(rig, shift.id)
    assert clear(rig, shift.id, seq, opening_float=100000, counted_cash=100800).code == (
        "reason_needed"
    )
    again = clear(rig, shift.id, seq, opening_float=100000, counted_cash=100700)
    assert again.code == "cleared"
    kept = resolution(rig, shift.id)
    assert (kept.counted_cash, kept.reason) == (100700, "Recontado a mano")
