"""#293 round 2: a shift keeps every opening and close it received (`Shift.received`, who pushed
it and when), a person's resolution stands over them, and a proven recount replaces the count of
a shift that is not held (contract 03 v0.8, section 5.1 rule 6 and section 5.9)."""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import CASHIER, CTX, MANAGER, STAFF, STRANGER, WAITER, at, shift, shift_close

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_shift
from tamal_pos_core.context import PushContext
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import standing_count, standing_float

CONFLICT = [SyncFlag.sync_conflict]
# #175 review: the kept close's person sent another count with no reason: held, and flagged as a
# change of a count they had seen with no manager's PIN
CLOSER_CHANGED = [SyncFlag.permission_missing, SyncFlag.sync_conflict]
OWNER_TABLET, HOSTILE_TABLET = UUID(int=20), UUID(int=21)
OWNER_USER = UUID(int=99)
KNOWS = replace(CTX, staff=STAFF)
FAKER = MANAGER
"""Who signs the hostile tablet's closes: someone the location knows, with `pos.shift`, so
`sync_conflict` is the only flag a test looks at (`unknown_staff` is test_flags_shifts_*)."""


def ctx(device: UUID, minute: float, base: PushContext = KNOWS) -> PushContext:
    return replace(base, device_id=device, received_at=at(minute * 60))


def merged(stored: p.Shift | None, pushed: p.Shift, context: PushContext) -> p.Shift:
    document = merge_shift(stored, pushed, context).document
    assert document is not None
    return document


def closes(shift_: p.Shift) -> list[tuple[UUID | None, object, int]]:
    return [(r.device_id, r.received_at, r.close.counted_cash) for r in shift_.received if r.close]


def report(shift_: p.Shift) -> p.ShiftReport:
    return shift_report(shift_, [], [], location_name="Centro", names={}, shifts=[])


def recount(
    t: float, counted: int, *, by: UUID = CASHIER, reason: str | None = "Conté otra vez"
) -> p.Shift:
    # #175: the closer's (the cashier's) recount names the manager who allowed it
    approver = MANAGER if by == CASHIER else None
    close = shift_close(t, counted, by=by).model_copy(
        update={"recount_reason": reason, "authorized_by": approver}
    )
    return shift(t=t, close=close)


@pytest.fixture
def opened() -> p.Shift:
    return merged(None, shift(), ctx(OWNER_TABLET, 1))


def test_an_early_fake_close_then_the_honest_close_keeps_both_and_holds(opened: p.Shift) -> None:
    fake = shift(t=5, close=shift_close(5, 0, by=FAKER))
    honest = shift(t=50, close=shift_close(50, 150500))
    after_fake = merge_shift(opened, fake, ctx(HOSTILE_TABLET, 2))
    assert after_fake.result.flags == []  # the first close: nothing to disagree with yet
    assert after_fake.document is not None
    held = merge_shift(after_fake.document, honest, ctx(OWNER_TABLET, 3))
    assert held.result.flags == CONFLICT
    kept = held.document
    assert kept is not None and kept.close == fake.close  # of two closes the earliest is kept
    assert closes(kept) == [(HOSTILE_TABLET, at(120), 0), (OWNER_TABLET, at(180), 150500)]
    ((opening,),) = [[r.opening for r in kept.received if r.opening]]
    assert opening == p.ShiftOpening(
        device_id=OWNER_TABLET, opened_at=at(0), opened_by=CASHIER, opening_float=150000
    )
    # the report shows the shift held, both counts, and counts the kept one until it is cleared
    shown = report(kept)
    assert shown.shift.flags == CONFLICT
    assert {r.close.counted_cash for r in shown.shift.received if r.close} == {0, 150500}
    assert (shown.opening_float, shown.counted_cash, shown.difference) == (150000, 0, -150000)
    # the other order of arrival keeps the same close, the same values and the same flag
    other = merged(merged(opened, honest, ctx(OWNER_TABLET, 3)), fake, ctx(HOSTILE_TABLET, 2))
    assert other.close == kept.close and other.flags == CONFLICT
    assert sorted(closes(other), key=str) == sorted(closes(kept), key=str)


def test_another_opening_is_kept_with_who_pushed_it(opened: p.Shift) -> None:
    other = merged(opened, shift(t=10, opening_float=1, opened_by=WAITER), ctx(HOSTILE_TABLET, 2))
    assert other.flags == CONFLICT and other.opening_float == 150000
    floats = [(r.device_id, r.opening.opening_float) for r in other.received if r.opening]
    assert floats == [(OWNER_TABLET, 150000), (HOSTILE_TABLET, 1)]


def resolve(held: p.Shift, opening_float: int, counted: int | None) -> p.Shift:
    """What `app.pos_shift_clear_conflict` stores: the resolution, and no `sync_conflict`."""
    resolution = p.ShiftResolution(
        at=at(600), by=OWNER_USER, opening_float=opening_float, counted_cash=counted
    )
    flags = [flag for flag in held.flags if flag is not SyncFlag.sync_conflict]
    return held.model_copy(update={"resolution": resolution, "flags": flags})


def test_a_resolution_stands_and_seen_values_do_not_hold_the_shift_again(opened: p.Shift) -> None:
    fake = shift(t=5, close=shift_close(5, 0, by=FAKER))
    honest = shift(t=50, close=shift_close(50, 150500))
    held = merged(merged(opened, fake, ctx(HOSTILE_TABLET, 2)), honest, ctx(OWNER_TABLET, 3))
    cleared = resolve(held, 150000, 150500)
    assert (standing_float(cleared), standing_count(cleared)) == (150000, 150500)
    shown = report(cleared)
    assert (shown.expected_cash, shown.counted_cash, shown.difference) == (150000, 150500, 500)
    # both tablets push what they had again: nothing changes and nothing is held
    for document, device in ((fake, HOSTILE_TABLET), (honest, OWNER_TABLET)):
        again = merge_shift(cleared, document, ctx(device, 20))
        assert again.result.outcome is PushOutcome.unchanged and again.result.flags == []
    # a value never seen holds it again; the resolution still stands until the next clearance
    new = merged(cleared, shift(t=40, close=shift_close(40, 7, by=FAKER)), ctx(HOSTILE_TABLET, 21))
    # #175: the kept close's person counted again with no reason and no manager's PIN
    assert new.flags == CLOSER_CHANGED and new.resolution == cleared.resolution
    assert (report(new).counted_cash, len(closes(new))) == (150500, 3)


def test_a_proven_recount_replaces_the_count_of_a_shift_that_is_not_held(opened: p.Shift) -> None:
    closed = merged(opened, shift(t=10, close=shift_close(10, 150000)), ctx(OWNER_TABLET, 2))
    again = merge_shift(closed, recount(30, 150700), ctx(OWNER_TABLET, 3))
    assert again.result.outcome is PushOutcome.merged and again.result.flags == []
    after = again.document
    assert after is not None and after.close == closed.close  # the first count is never dropped
    assert closes(after) == [(OWNER_TABLET, at(120), 150000), (OWNER_TABLET, at(180), 150700)]
    assert report(after).counted_cash == 150700 and standing_count(after) == 150700
    # the same recount again is unchanged; a later recount stands over it
    assert merge_shift(after, recount(30, 150700), ctx(OWNER_TABLET, 4)).result.outcome is (
        PushOutcome.unchanged
    )
    later = merged(after, recount(40, 150600), ctx(OWNER_TABLET, 5))
    assert later.flags == [] and standing_count(later) == 150600


@pytest.mark.parametrize(
    ("pushed", "base"),
    [
        (recount(30, 1, reason=None), KNOWS),  # no reason: just another close
        (recount(5, 1), KNOWS),  # not after the close it corrects
        (recount(30, 1, by=WAITER), KNOWS),  # a waiter holds no `pos.shift`
        (recount(30, 1, by=STRANGER), KNOWS),  # nobody the location knows
    ],
    ids=["no-reason", "earlier", "no-permission", "unknown"],
)
def test_a_recount_that_does_not_qualify_holds_the_shift(
    opened: p.Shift, pushed: p.Shift, base: PushContext
) -> None:
    closed = merged(opened, shift(t=10, close=shift_close(10, 150000)), ctx(OWNER_TABLET, 2))
    held = merged(closed, pushed, ctx(HOSTILE_TABLET, 3, base))
    assert SyncFlag.sync_conflict in held.flags
    # while held the kept close counts: the earliest, so the "earlier" one in that case
    assert held.close is not None and standing_count(held) == held.close.counted_cash
    assert len(closes(held)) == 2


def test_an_unproven_recount_holds_the_shift_and_says_so(opened: p.Shift) -> None:
    closed = merged(opened, shift(t=10, close=shift_close(10, 150000)), ctx(OWNER_TABLET, 2))
    checked = replace(KNOWS, proof_keys={})  # the server checks PIN proofs; this tablet has none
    held = merge_shift(closed, recount(30, 1), ctx(HOSTILE_TABLET, 3, checked))
    assert held.result.flags == [SyncFlag.sync_conflict, SyncFlag.identity_unverified]
    assert held.document is not None and standing_count(held.document) == 150000


def test_a_recount_of_a_held_or_resolved_shift_waits_for_a_person(opened: p.Shift) -> None:
    closed = merged(opened, shift(t=10, close=shift_close(10, 150000)), ctx(OWNER_TABLET, 2))
    held = merged(closed, shift(t=5, close=shift_close(5, 0, by=FAKER)), ctx(HOSTILE_TABLET, 3))
    still = merged(held, recount(30, 150700), ctx(OWNER_TABLET, 4))
    assert still.flags == CONFLICT and standing_count(still) == 0  # the kept close, while held
    cleared = resolve(still, 150000, 150000)
    again = merged(cleared, recount(40, 150800), ctx(OWNER_TABLET, 5))
    assert again.flags == CONFLICT and standing_count(again) == 150000


def test_a_resolution_of_an_open_shift_leaves_the_count_to_its_close(opened: p.Shift) -> None:
    held = merged(opened, shift(t=10, opening_float=1), ctx(HOSTILE_TABLET, 2))
    cleared = resolve(held, 150000, None)
    closed = merged(cleared, shift(t=20, close=shift_close(20, 150300)), ctx(OWNER_TABLET, 3))
    assert closed.flags == [] and (standing_float(closed), standing_count(closed)) == (
        150000,
        150300,
    )
    assert report(closed).difference == 300


def test_received_is_bounded_per_device_and_the_flag_still_rises(opened: p.Shift) -> None:
    current = opened
    for n in range(25):
        close = shift_close(10 + n, n)
        current = merged(current, shift(t=10, close=close), ctx(HOSTILE_TABLET, 2 + n))
    assert len(current.received) == 1 + p.SHIFT_RECEIVED_PER_DEVICE
    assert current.flags == CLOSER_CHANGED  # #175: the closer's other counts, no manager's PIN


def test_what_a_device_sends_in_received_or_resolution_is_ignored(opened: p.Shift) -> None:
    claimed = shift(
        t=10,
        received=[p.ShiftReceived(device_id=None, received_at=at(0), close=shift_close(1, 9))],
        resolution=p.ShiftResolution(at=at(0), by=OWNER_USER, opening_float=0, counted_cash=None),
    )
    again = merge_shift(opened, claimed, ctx(HOSTILE_TABLET, 2))
    assert again.document is not None
    assert again.document.received == opened.received and again.document.resolution is None


def test_the_order_of_counted_denominations_is_not_another_close(opened: p.Shift) -> None:
    counted = [
        p.DenominationCount(denomination=50000, count=3),
        p.DenominationCount(denomination=100, count=0),
    ]
    first = shift_close(10, 150000).model_copy(update={"counted": counted})
    closed = merged(opened, shift(t=10, close=first), ctx(OWNER_TABLET, 2))
    reordered = first.model_copy(update={"counted": counted[::-1]})
    again = merge_shift(closed, shift(t=10, close=reordered), ctx(OWNER_TABLET, 3))
    assert again.result.outcome is PushOutcome.unchanged and again.result.flags == []
