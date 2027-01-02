"""#175 (proposed, recommended default "recontar-pin"; design 08 section 6.2): once the person who
closed a shift has seen "Debía haber" and the difference, a new count of that drawer needs a
manager's PIN, and the server is the one that checks it.

- The closer's recount stands only with `authorized_by`: someone else who may reopen
  (`pos.reopen`), and the proof that their PIN was typed for this one recount (this shift, this
  person, this count, this reason, at the recount's instant). A manager counting their own shift
  is the closer too: another manager approves.
- One without it is stored (in `received`) and held for a person (`sync_conflict`), flagged
  `permission_missing` (no approver, or one who may not) or `identity_unverified` (a proof made
  for anything else), and never applied: the count that stands is still the first one.
- The first count is the kept close, set once (the earliest), whatever came after it.
- A manager who counts another person's shift needs no second PIN, as before.

Money in centavos: 150000 is $1,500.00.
"""

import itertools
from collections.abc import Callable
from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    DEVICE0,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    VERIFIER_KEY,
    WAITER,
    at,
    authorization,
    cash,
    shift,
    shift_close,
)
from test_flags_shifts_and_push import CHECKED

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRejection
from tamal_pos_core import merge_shift
from tamal_pos_core.context import PushContext
from tamal_pos_core.shift_values import values_of
from tamal_pos_core.shifts import standing_count

OTHER_MANAGER, OTHER_TABLET = UUID(int=17), UUID(int=21)
_OTHER_KEY = pin.proof_key(VERIFIER_KEY, pin.pin_key("2468", OTHER_MANAGER.bytes, 100_000))
KEYS = {**PROOF_KEYS, OTHER_MANAGER: _OTHER_KEY}
FIRST, RECOUNTED = 150000, 150250
REASON = "Faltó contar un billete de 200"


def _session(n: int, who: UUID, device: UUID = DEVICE0) -> p.PinSession:
    session_id = UUID(int=4_000 + n)
    message = pin.session_message(session_id, who, device, at(0))
    proof = pin.prove(KEYS[who], message)
    return p.PinSession(
        id=session_id, staff_id=who, device_id=device, started_at=at(0), proof=proof
    )


SESSIONS = [
    _session(n, who, device)
    for n, (who, device) in enumerate(
        itertools.product((CASHIER, MANAGER, OTHER_MANAGER), (DEVICE0, OTHER_TABLET))
    )
]


def ctx(minute: float, device: UUID = DEVICE0) -> PushContext:
    return replace(
        CHECKED,
        device_id=device,
        proof_keys=KEYS,
        pin_holders=frozenset(KEYS),  # TM-2264: who has a PIN on record here
        pin_sessions=[s for s in SESSIONS if s.device_id == device],
        staff={**STAFF, OTHER_MANAGER: ROLE_PERMISSIONS[Role.manager]},
        received_at=at(minute * 60),
    )


def merged(stored: p.Shift | None, pushed: p.Shift, context: PushContext) -> p.Shift:
    document = merge_shift(stored, pushed, context).document
    assert document is not None  # stored, never refused
    return document


def closed(by: UUID = CASHIER) -> p.Shift:
    """Opened and closed on the tablet, counting $1,500.00: the result shows on the close."""
    opened = merged(None, shift(opened_by=by), ctx(1))
    close = shift_close(600, FIRST, by=by)
    return merged(opened, shift(t=600, opened_by=by, close=close), ctx(11))


def recount_proof(
    approver: UUID,
    close: p.ShiftClose,
    *,
    shift_id: UUID | None = None,
    device: UUID = DEVICE0,
) -> str:
    message = pin.recount_authorization_message(
        approver,
        device,
        shift_id or shift().id,
        close.at,
        by=close.by,
        counted_cash=close.counted_cash,
        reason=close.recount_reason or "",
    )
    return pin.prove(KEYS[approver], message)


def recount(
    by: UUID = CASHIER,
    *,
    approver: UUID | None = None,
    proof: str | None = None,
    t: float = 1200,
    counted: int = RECOUNTED,
    opened_by: UUID = CASHIER,
) -> p.Shift:
    close = shift_close(t, counted, by=by).model_copy(update={"recount_reason": REASON})
    if approver is not None:
        signed = proof or recount_proof(approver, close)
        close = close.model_copy(update={"authorized_by": approver, "authorization_proof": signed})
    return shift(t=t, opened_by=opened_by, close=close)


def counts(document: p.Shift) -> list[int]:
    """Every count a person can pick when they clear the shift."""
    return sorted(r.close.counted_cash for r in values_of(document) if r.close)


def test_a_closers_recount_without_a_pin_is_stored_flagged_and_never_applied() -> None:
    first = closed()
    after = merged(first, recount(CASHIER), ctx(21))
    assert SyncFlag.sync_conflict in after.flags
    assert SyncFlag.permission_missing in after.flags
    assert standing_count(after) == FIRST  # never applied
    assert after.close == first.close  # the first count, kept
    assert RECOUNTED in counts(after)  # stored for a person to see


def test_a_closers_recount_with_another_managers_pin_stands_and_keeps_the_first_count() -> None:
    first = closed()
    after = merged(first, recount(CASHIER, approver=MANAGER), ctx(21))
    assert after.flags == []
    assert standing_count(after) == RECOUNTED
    assert after.close == first.close  # the first count stays, set once
    assert after.recount is not None and after.recount.close is not None
    assert after.recount.close.authorized_by == MANAGER  # who approved, at the recount's `at`
    assert after.recount.close.at == at(1200)


def test_the_first_count_is_set_once_whatever_comes_after() -> None:
    first = closed()
    approved = merged(first, recount(CASHIER, approver=MANAGER), ctx(21))
    again = merged(approved, recount(CASHIER, approver=MANAGER, t=1500, counted=150300), ctx(26))
    assert standing_count(again) == 150300
    assert again.close == first.close


def _signed_for_a_cash_movement() -> str:
    movement = cash(1, 250, authorized_by=MANAGER, t=1200)
    return authorization(MANAGER, "cash_movement", movement.id, t=1200, movement=movement)


def _signed_for(shift_id: UUID | None = None, **change: object) -> str:
    close = shift_close(1200, RECOUNTED).model_copy(update={"recount_reason": REASON, **change})
    return recount_proof(MANAGER, close, shift_id=shift_id)


@pytest.mark.parametrize(
    "proof",
    [
        pytest.param(_signed_for_a_cash_movement, id="a cash movement's"),
        pytest.param(lambda: _signed_for(recount_reason="Otra razón"), id="another reason"),
        pytest.param(lambda: _signed_for(counted_cash=150500), id="another count"),
        pytest.param(lambda: _signed_for(by=MANAGER), id="another person's recount"),
        pytest.param(lambda: _signed_for(at=at(1260)), id="another instant"),
        pytest.param(lambda: _signed_for(shift_id=shift(2).id), id="another shift"),
    ],
)
def test_a_pin_given_for_anything_else_is_rejected(proof: Callable[[], str]) -> None:
    first = closed()
    after = merged(first, recount(CASHIER, approver=MANAGER, proof=proof()), ctx(21))
    assert SyncFlag.identity_unverified in after.flags
    assert SyncFlag.sync_conflict in after.flags
    assert standing_count(after) == FIRST
    assert RECOUNTED in counts(after)


def test_a_pin_typed_on_another_tablet_is_rejected() -> None:
    first = closed()
    close = shift_close(1200, RECOUNTED).model_copy(update={"recount_reason": REASON})
    elsewhere = recount_proof(MANAGER, close, device=OTHER_TABLET)
    after = merged(first, recount(CASHIER, approver=MANAGER, proof=elsewhere), ctx(21))
    assert SyncFlag.identity_unverified in after.flags
    assert standing_count(after) == FIRST


def test_the_approver_may_reopen_and_is_not_the_closer() -> None:
    # a cashier's PIN is no manager's: her own is refused before it is stored (TM-2264) ...
    by_cashier = merge_shift(closed(), recount(CASHIER, approver=CASHIER), ctx(21))
    assert by_cashier.document is None
    assert by_cashier.result.code is PushRejection.needs_second_manager
    # ... and a waiter's, who may not reopen, is stored and held
    by_waiter = merged(closed(), recount(CASHIER, approver=WAITER), ctx(21))
    assert SyncFlag.permission_missing in by_waiter.flags
    assert standing_count(by_waiter) == FIRST
    # a manager who counts their own shift is its closer: with another manager with a PIN here
    # their own PIN does not approve it (TM-2264: refused; alone, it would) ...
    own = merge_shift(
        closed(MANAGER), recount(MANAGER, approver=MANAGER, opened_by=MANAGER), ctx(21)
    )
    assert own.document is None
    assert own.result.code is PushRejection.needs_second_manager
    # ... nor does no PIN; another manager's does
    bare = merged(closed(MANAGER), recount(MANAGER, opened_by=MANAGER), ctx(21))
    assert standing_count(bare) == FIRST and SyncFlag.permission_missing in bare.flags
    other = recount(MANAGER, approver=OTHER_MANAGER, opened_by=MANAGER)
    approved = merged(closed(MANAGER), other, ctx(21))
    assert approved.flags == [] and standing_count(approved) == RECOUNTED


def test_a_manager_counting_another_persons_shift_needs_no_second_pin() -> None:
    """Unchanged (#363): the manager did not close it, so they saw no result of their own."""
    after = merged(closed(), recount(MANAGER), ctx(21))
    assert after.flags == [] and standing_count(after) == RECOUNTED
    assert after.close is not None and after.close.counted_cash == FIRST


def test_the_flag_stays_with_the_held_recount_on_every_later_push() -> None:
    held = merged(closed(), recount(CASHIER), ctx(21))
    again = merged(held, shift(t=1300, close=shift_close(600, FIRST)), ctx(23))
    assert SyncFlag.permission_missing in again.flags
    assert standing_count(again) == FIRST


def test_two_tablets_in_any_order_end_the_same() -> None:
    """The cashier's approved recount on her tablet and a recount of hers with no PIN from
    another tablet: in either order the shift is held for a person, the first count and the
    count that stands are the same, both counts are there to pick, and the flags agree."""
    approved = (recount(CASHIER, approver=MANAGER), ctx(21))
    bare = (recount(CASHIER, t=1300, counted=150500), ctx(22, OTHER_TABLET))
    ends = []
    for order in ([approved, bare], [bare, approved]):
        document = closed()
        for pushed, context in order:
            document = merged(document, pushed, context)
        ends.append((document.close, standing_count(document), counts(document), document.flags))
    assert ends[0] == ends[1]
    first_count, standing, values, flags = ends[0]
    assert first_count is not None and first_count.counted_cash == FIRST
    assert standing == FIRST
    assert values == [FIRST, RECOUNTED, 150500]
    assert flags == [SyncFlag.permission_missing, SyncFlag.sync_conflict]
