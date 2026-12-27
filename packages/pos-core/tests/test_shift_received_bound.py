"""#293 round 3: what bounds `Shift.received`, and who may recount (contract 03 v0.8, section
5.1 rule 6).

A tablet that sends many values of one shift keeps only its first and its latest of each kind,
so it can never push another tablet's value out: the honest close stays stored, visible and the
shift held, in either order of arrival. A recount stands only from the person who closed the
shift or from a person who may reopen (a manager); the latest is the latest the server applied
(since v0.8.1, `Shift.recount`; another person's recount over it holds: test_shift_recount_holds).
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, CTX, MANAGER, STAFF, at, shift, shift_close

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_shift
from tamal_pos_core.context import PushContext
from tamal_pos_core.shifts import standing_count

CONFLICT = [SyncFlag.sync_conflict]
# #175 review: the fake closes are the closer's own (the kept close's person) with no reason, so
# they are also a change of a count she had seen with no manager's PIN
CLOSER_CHANGED = [SyncFlag.permission_missing, SyncFlag.sync_conflict]
OWNER_TABLET, HOSTILE_TABLET, BACK_TABLET = UUID(int=20), UUID(int=21), UUID(int=22)
OTHER_CASHIER = UUID(int=15)
KNOWS = replace(CTX, staff={**STAFF, OTHER_CASHIER: ROLE_PERMISSIONS[Role.cashier]})
HONEST = 150500
FLOOD = 60


def ctx(device: UUID, minute: float) -> PushContext:
    return replace(KNOWS, device_id=device, received_at=at(minute * 60))


def merged(stored: p.Shift | None, pushed: p.Shift, context: PushContext) -> p.Shift:
    document = merge_shift(stored, pushed, context).document
    assert document is not None
    return document


def opened() -> p.Shift:
    return merged(None, shift(), ctx(OWNER_TABLET, 1))


def fake(n: int) -> p.Shift:
    """The hostile tablet's n-th close: always earlier than the honest one, each another count."""
    return shift(t=5 + n, close=shift_close(5 + n, n, by=MANAGER))


def honest() -> p.Shift:
    return shift(t=100, close=shift_close(100, HONEST))


def flood(stored: p.Shift, first_minute: float) -> p.Shift:
    current = stored
    for n in range(FLOOD):
        current = merged(current, fake(n), ctx(HOSTILE_TABLET, first_minute + n / 100))
    return current


def values_of(shift_: p.Shift, device: UUID) -> list[p.ShiftReceived]:
    return [r for r in shift_.received if r.device_id == device]


def counts(shift_: p.Shift) -> set[int]:
    return {r.close.counted_cash for r in shift_.received if r.close}


def test_a_flood_of_fake_closes_first_cannot_push_out_the_honest_close() -> None:
    before = flood(opened(), 2)
    answer = merge_shift(before, honest(), ctx(OWNER_TABLET, 9))
    assert answer.result.outcome is PushOutcome.merged and answer.result.flags == CLOSER_CHANGED
    after = answer.document
    assert after is not None and HONEST in counts(after)
    assert [r.close.counted_cash for r in values_of(after, OWNER_TABLET) if r.close] == [HONEST]
    # the hostile tablet keeps its first and its latest close, nothing in between
    assert [r.close.counted_cash for r in values_of(after, HOSTILE_TABLET) if r.close] == [
        0,
        FLOOD - 1,
    ]


def test_a_flood_of_fake_closes_after_the_honest_close_cannot_push_it_out() -> None:
    closed = merged(opened(), honest(), ctx(OWNER_TABLET, 2))
    after = flood(closed, 3)
    assert after.flags == CLOSER_CHANGED and HONEST in counts(after)
    assert len(values_of(after, HOSTILE_TABLET)) == p.SHIFT_RECEIVED_PER_DEVICE
    # and it never stops being held: one more fake close still holds it
    again = merge_shift(after, fake(FLOOD + 1), ctx(HOSTILE_TABLET, 9))
    assert again.result.flags == CLOSER_CHANGED and again.document is not None
    assert HONEST in counts(again.document)


def test_a_flood_of_openings_keeps_the_first_opening_and_every_other_tablets() -> None:
    current = opened()
    for n in range(FLOOD):
        other = shift(t=10, opening_float=n + 1)
        current = merged(current, other, ctx(HOSTILE_TABLET, 2 + n / 100))
    current = merged(current, shift(t=10, opening_float=7), ctx(BACK_TABLET, 9))
    floats = [(r.device_id, r.opening.opening_float) for r in current.received if r.opening]
    assert (OWNER_TABLET, 150000) in floats and (BACK_TABLET, 7) in floats
    assert [f for d, f in floats if d == HOSTILE_TABLET] == [1, FLOOD]
    assert current.flags == CONFLICT and current.opening_float == 150000


def test_each_tablet_keeps_at_most_its_first_and_latest_of_each_kind() -> None:
    current = flood(merged(opened(), honest(), ctx(OWNER_TABLET, 2)), 3)
    for n in range(5):
        current = merged(current, fake(100 + n), ctx(BACK_TABLET, 5 + n / 100))
    for device in (OWNER_TABLET, HOSTILE_TABLET, BACK_TABLET):
        closes = [r for r in values_of(current, device) if r.close]
        assert 1 <= len(closes) <= p.SHIFT_RECEIVED_PER_DEVICE
    assert HONEST in counts(current)


# Recount: who may, and which is latest ----------------------------------------------------------


def recount(t: float, counted: int, by: UUID) -> p.Shift:
    """#175: the closer's (the cashier's) recount names the manager who allowed it; the PIN
    proofs are not checked here (`test_recount_pin_175.py` checks them)."""
    approver = MANAGER if by == CASHIER else None
    close = shift_close(t, counted, by=by).model_copy(
        update={"recount_reason": "Conté otra vez", "authorized_by": approver}
    )
    return shift(t=t, close=close)


def closed_by_cashier() -> p.Shift:
    return merged(opened(), shift(t=10, close=shift_close(10, 150000)), ctx(OWNER_TABLET, 2))


def test_another_cashiers_recount_holds_the_shift() -> None:
    held = merged(closed_by_cashier(), recount(30, 1, OTHER_CASHIER), ctx(OWNER_TABLET, 3))
    assert held.flags == CONFLICT and standing_count(held) == 150000


def test_the_closers_or_a_managers_recount_stands() -> None:
    by_closer = merged(closed_by_cashier(), recount(30, 150100, CASHIER), ctx(OWNER_TABLET, 3))
    assert by_closer.flags == [] and standing_count(by_closer) == 150100
    by_manager = merged(closed_by_cashier(), recount(40, 150200, MANAGER), ctx(BACK_TABLET, 4))
    assert by_manager.flags == [] and standing_count(by_manager) == 150200
    # another person's recount over a standing one holds: test_shift_recount_holds (#363)


def test_the_latest_recount_is_the_latest_the_server_applied_not_the_latest_clock() -> None:
    # a recount stamped far in the future (`clock_skew`, not held), then a real one by the
    # same person from another tablet: it stands
    future = merged(closed_by_cashier(), recount(99_999, 150900, CASHIER), ctx(OWNER_TABLET, 3))
    assert future.flags == [SyncFlag.clock_skew] and standing_count(future) == 150900
    real = merged(future, recount(40, 150200, CASHIER), ctx(BACK_TABLET, 4))
    assert SyncFlag.sync_conflict not in real.flags and standing_count(real) == 150200


def test_an_older_recount_from_the_same_tablet_does_not_stand() -> None:
    current = closed_by_cashier()
    for t, counted, minute in ((30, 150100, 3), (40, 150200, 4)):
        current = merged(current, recount(t, counted, CASHIER), ctx(OWNER_TABLET, minute))
    stale = merged(current, recount(35, 150150, CASHIER), ctx(OWNER_TABLET, 5))
    assert stale.flags == CONFLICT and standing_count(stale) == 150000  # held: the kept close
