"""#362 and #363: the recount that stands (contract 03 v0.8.1, section 5.1 rule 6).

#363 (ERMO's hold-clean rule, 2026-12-07): a recount by another person than the one who made
the standing recount changes money a manager already saw, so it holds the shift
(`sync_conflict`) and a person picks; it never replaces the standing recount silently. The
standing recount is the latest one that qualified in the order the server applied them (the
location's sync lock), not the order of the requests' clocks.

#362: the standing recount is kept apart from each tablet's first and latest values
(`Shift.recount`), so a shared tablet's next value never pushes it out; storage stays bounded
(one value more per shift).

Money in centavos: 150000 is $1,500.00.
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
from tamal_pos_core.shift_values import values_of
from tamal_pos_core.shifts import standing_count

CONFLICT = [SyncFlag.sync_conflict]
SHARED_TABLET, BACK_TABLET, FRONT_TABLET = UUID(int=20), UUID(int=22), UUID(int=23)
OTHER_CASHIER, THIRD_CASHIER = UUID(int=15), UUID(int=16)
KNOWS = replace(
    CTX,
    staff={
        **STAFF,
        OTHER_CASHIER: ROLE_PERMISSIONS[Role.cashier],
        THIRD_CASHIER: ROLE_PERMISSIONS[Role.cashier],
    },
)
CLOSED_COUNT = 150000
MANAGERS_COUNT = 150250


def ctx(device: UUID, minute: float) -> PushContext:
    return replace(KNOWS, device_id=device, received_at=at(minute * 60))


def merged(stored: p.Shift | None, pushed: p.Shift, context: PushContext) -> p.Shift:
    document = merge_shift(stored, pushed, context).document
    assert document is not None
    return document


def recount(t: float, counted: int, by: UUID, approver: UUID | None = None) -> p.Shift:
    """#175: the closer's recount names the manager who allowed it (`approver`); these PIN
    proofs are not checked here (`test_recount_pin_175.py` checks them)."""
    close = shift_close(t, counted, by=by).model_copy(
        update={"recount_reason": "Conté otra vez", "authorized_by": approver}
    )
    return shift(t=t, close=close)


def closed() -> p.Shift:
    """The cashier opened and closed the shift on the shared tablet, counting $1,500.00."""
    opened = merged(None, shift(), ctx(SHARED_TABLET, 1))
    return merged(opened, shift(t=10, close=shift_close(10, CLOSED_COUNT)), ctx(SHARED_TABLET, 2))


def managers_recount() -> p.Shift:
    """A manager recounted on the same tablet: $1,502.50 stands, with no hold."""
    after = merged(closed(), recount(30, MANAGERS_COUNT, MANAGER), ctx(SHARED_TABLET, 3))
    assert after.flags == [] and standing_count(after) == MANAGERS_COUNT
    return after


def counts(shift_: p.Shift) -> list[int]:
    """Every count a person can pick in the clearance (the held list's values)."""
    return [r.close.counted_cash for r in values_of(shift_) if r.close]


# #363: who may replace a standing recount -----------------------------------------------------


def test_the_closers_recount_after_a_managers_standing_recount_holds_the_shift() -> None:
    closers = recount(40, 149900, CASHIER, MANAGER)
    answer = merge_shift(managers_recount(), closers, ctx(BACK_TABLET, 4))
    assert answer.result.outcome is PushOutcome.merged and answer.result.flags == CONFLICT
    held = answer.document
    assert held is not None and standing_count(held) == CLOSED_COUNT  # the kept close, held
    assert held.recount is not None and held.recount.close is not None
    assert held.recount.close.counted_cash == MANAGERS_COUNT  # never silently replaced
    assert {CLOSED_COUNT, MANAGERS_COUNT, 149900} <= set(counts(held))


def test_a_managers_recount_after_the_closers_standing_recount_holds_the_shift() -> None:
    by_closer = merged(closed(), recount(30, 150100, CASHIER, MANAGER), ctx(SHARED_TABLET, 3))
    assert by_closer.flags == [] and standing_count(by_closer) == 150100
    held = merged(by_closer, recount(40, 150200, MANAGER), ctx(BACK_TABLET, 4))
    assert held.flags == CONFLICT and standing_count(held) == CLOSED_COUNT
    assert {150100, 150200} <= set(counts(held))


def test_the_same_person_may_recount_again_and_their_latest_stands() -> None:
    again = merged(managers_recount(), recount(40, 150300, MANAGER), ctx(BACK_TABLET, 4))
    assert again.flags == [] and standing_count(again) == 150300
    assert again.recount is not None and again.recount.device_id == BACK_TABLET


def test_the_standing_recount_is_the_last_applied_not_the_earliest_request_clock() -> None:
    # Two of the manager's recounts race for the location's lock: the one whose request
    # arrived later (minute 5) is applied first, the earlier request (minute 4) applies last.
    first = merged(closed(), recount(40, 150400, MANAGER), ctx(FRONT_TABLET, 5))
    last = merged(first, recount(41, 150300, MANAGER), ctx(BACK_TABLET, 4))
    assert last.flags == [] and standing_count(last) == 150300


def test_a_recount_after_a_hold_was_cleared_still_waits_for_a_person() -> None:
    held = merged(managers_recount(), recount(40, 1, OTHER_CASHIER), ctx(SHARED_TABLET, 4))
    resolution = p.ShiftResolution(
        at=at(300), by=UUID(int=99), opening_float=150000, counted_cash=MANAGERS_COUNT
    )
    cleared = held.model_copy(update={"flags": [], "resolution": resolution})
    assert standing_count(cleared) == MANAGERS_COUNT
    again = merged(cleared, recount(50, 150600, MANAGER), ctx(BACK_TABLET, 6))
    assert again.flags == CONFLICT and standing_count(again) == MANAGERS_COUNT


# #362: a shared tablet's next value never pushes out the standing recount -----------------------


def test_another_cashiers_recount_on_the_same_tablet_keeps_the_managers_amount() -> None:
    held = merged(managers_recount(), recount(40, 1, OTHER_CASHIER), ctx(SHARED_TABLET, 4))
    assert held.flags == CONFLICT and standing_count(held) == CLOSED_COUNT
    assert MANAGERS_COUNT in counts(held)  # the clearance lists it: no reason needed to pick it
    # and still after more values from that tablet
    for n, person in enumerate((THIRD_CASHIER, OTHER_CASHIER, THIRD_CASHIER)):
        held = merged(held, recount(50 + n, 2 + n, person), ctx(SHARED_TABLET, 5 + n))
    assert held.flags == CONFLICT and MANAGERS_COUNT in counts(held)
    assert held.recount is not None and held.recount.close is not None
    assert held.recount.close.counted_cash == MANAGERS_COUNT


def test_storage_stays_bounded_per_tablet_plus_the_one_standing_recount() -> None:
    current = managers_recount()
    for n in range(30):
        current = merged(current, recount(40 + n, n, OTHER_CASHIER), ctx(SHARED_TABLET, 4 + n))
    closes = [r for r in current.received if r.close and r.device_id == SHARED_TABLET]
    assert len(closes) == p.SHIFT_RECEIVED_PER_DEVICE
    assert len(values_of(current)) <= len(current.received) + 1
    assert MANAGERS_COUNT in counts(current)


def test_the_standing_recount_sent_again_after_it_left_received_changes_nothing() -> None:
    held = merged(managers_recount(), recount(40, 1, OTHER_CASHIER), ctx(SHARED_TABLET, 4))
    assert MANAGERS_COUNT not in [r.close.counted_cash for r in held.received if r.close]
    again = merge_shift(held, recount(30, MANAGERS_COUNT, MANAGER), ctx(SHARED_TABLET, 5))
    assert again.result.outcome is PushOutcome.unchanged


def test_what_a_device_sends_as_recount_is_ignored() -> None:
    claimed = p.ShiftReceived(device_id=None, received_at=at(0), close=recount(5, 9, CASHIER).close)
    pushed = shift(t=10, close=shift_close(10, CLOSED_COUNT), recount=claimed)
    stored = merged(merged(None, shift(), ctx(SHARED_TABLET, 1)), pushed, ctx(SHARED_TABLET, 2))
    assert stored.recount is None and standing_count(stored) == CLOSED_COUNT
    first = merged(None, pushed, ctx(SHARED_TABLET, 1))
    assert first.recount is None
