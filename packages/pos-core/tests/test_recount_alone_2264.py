"""TM-2264 (proposed, recommended default "recuento-marcado", blind loop r152): a manager who is
the only person at her location with a PIN who may reopen counts her own drawer again with her own
PIN. The server decides that she is alone from its own staff records as the push arrives
(`PushContext.staff` and the people with a PIN on record, `PushContext.pin_holders`), never from
the tablet's word.

- Alone: her recount, allowed by herself (`authorized_by` is the closer) with the proof of her
  PIN, stands like one another manager allowed; the corte and Alertas name it.
- Another person with a PIN who may reopen exists: the server refuses the recount before storing
  anything (`rejected`, code `needs_second_manager`): a manager's act that has not happened yet,
  not a sale. The first count stays.
- A cashier or a waiter never allows her own recount, and a waiter's recount never stands.
- The two-manager path is as before (`test_recount_pin_175`).

Money in centavos: 150000 is $1,500.00.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, MANAGER, PROOF_KEYS, STAFF, WAITER, shift, shift_close
from test_recount_pin_175 import (
    FIRST,
    KEYS,
    OTHER_MANAGER,
    RECOUNTED,
    closed,
    ctx,
    merged,
    recount,
    recount_proof,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRejection
from tamal_pos_core import merge_shift
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.recount_pin import RecountApproval, recount_approval, recounted_alone
from tamal_pos_core.shifts import standing_count


def alone(minute: float) -> PushContext:
    """The server's records: no other manager with a PIN here (the cashier and waiter have PINs)."""
    return replace(
        ctx(minute), proof_keys=PROOF_KEYS, pin_holders=frozenset(PROOF_KEYS), staff=dict(STAFF)
    )


def with_second_manager(minute: float) -> PushContext:
    """The same location with another manager who has a PIN."""
    return ctx(minute)  # KEYS, the PIN holders and the staff all hold OTHER_MANAGER


def own(by: UUID = MANAGER, **change: object) -> p.Shift:
    return recount(by, approver=by, opened_by=by, **change)  # type: ignore[arg-type]


def test_a_sole_manager_recounts_with_her_own_pin_and_it_stands() -> None:
    first = closed(MANAGER)
    after = merged(first, own(), alone(21))
    assert standing_count(after) == RECOUNTED
    assert after.close == first.close  # the first count stays, set once
    assert after.flags == []  # no hold: the corte and Alertas name it instead
    assert [c.by for c in recounted_alone(after)] == [MANAGER]


def test_a_second_manager_with_a_pin_gets_the_self_recount_refused_before_it_is_stored() -> None:
    first = closed(MANAGER)
    result = merge_shift(first, own(), with_second_manager(21))
    assert result.document is None  # nothing stored
    assert result.result.outcome is PushOutcome.rejected
    assert result.result.code is PushRejection.needs_second_manager
    # the tablet's claim is never read: the same push with the second manager given up stands
    gone = replace(
        with_second_manager(21),
        proof_keys={k: v for k, v in KEYS.items() if k != OTHER_MANAGER},
        pin_holders=frozenset(KEYS) - {OTHER_MANAGER},
    )
    assert standing_count(merged(first, own(), gone)) == RECOUNTED


def test_a_second_manager_whose_key_does_not_open_still_counts() -> None:
    """The real server leaves out of the proof keys a person whose sealed PIN key it cannot open
    (`ServerSecrets.proof_keys`); she still has a PIN on record, so the closer is not alone."""
    unopened = replace(
        with_second_manager(21), proof_keys={k: v for k, v in KEYS.items() if k != OTHER_MANAGER}
    )
    result = merge_shift(closed(MANAGER), own(), unopened)
    assert result.result.code is PushRejection.needs_second_manager


def test_a_second_manager_without_a_pin_does_not_count() -> None:
    """Nobody can type a PIN they do not have: the manager is still alone at the tablet."""
    no_pin = replace(alone(21), staff={**STAFF, OTHER_MANAGER: STAFF[MANAGER]})
    assert standing_count(merged(closed(MANAGER), own(), no_pin)) == RECOUNTED


def test_the_server_refuses_when_it_cannot_tell_who_has_a_pin() -> None:
    first = closed(MANAGER)
    unknown = [
        replace(alone(21), proof_keys=UNCHECKED),
        replace(alone(21), pin_holders=None),
        replace(alone(21), staff=None),
    ]
    for context in unknown:
        assert merge_shift(first, own(), context).result.code is PushRejection.needs_second_manager


def test_a_cashier_or_a_waiter_never_allows_her_own_recount() -> None:
    cashier = merge_shift(closed(CASHIER), own(CASHIER), alone(21))
    assert cashier.result.code is PushRejection.needs_second_manager
    # a waiter does not close drawers; a recount as if she had is refused the same way
    waiter = merge_shift(closed(WAITER), own(WAITER), alone(21))
    assert waiter.result.code is PushRejection.needs_second_manager


def test_a_waiter_never_recounts_anyone_elses_drawer() -> None:
    after = merged(closed(CASHIER), recount(WAITER), alone(21))
    assert standing_count(after) == FIRST
    assert SyncFlag.sync_conflict in after.flags


def test_the_self_recount_stays_stood_after_a_second_manager_is_hired() -> None:
    """Judged once, when it arrived: a later push of the shift does not undo it or flag it."""
    after = merged(closed(MANAGER), own(), alone(21))
    again = merged(after, shift(t=1300, opened_by=MANAGER, close=after.close), ctx(40))
    assert standing_count(again) == RECOUNTED
    assert again.flags == []
    assert len(recounted_alone(again)) == 1


def test_a_stood_self_recount_with_a_masked_reason_is_not_taken_for_a_new_one() -> None:
    """#912: the server keeps the reason masked and the tablet sends it as typed; sent again after
    a second manager is hired, it is the same close, never refused."""
    typed = own()
    assert typed.close is not None
    with_card = typed.close.model_copy(update={"recount_reason": "Tarjeta 4242 4242 4242 4242"})
    signed = with_card.model_copy(update={"authorization_proof": recount_proof(MANAGER, with_card)})
    pushed = typed.model_copy(update={"close": signed})
    after = merged(closed(MANAGER), pushed, alone(21))
    assert standing_count(after) == RECOUNTED
    again = merge_shift(after, pushed, with_second_manager(40))
    assert again.result.outcome is not PushOutcome.rejected
    assert again.document is not None and standing_count(again.document) == RECOUNTED


def test_the_two_manager_path_is_unchanged() -> None:
    other = recount(MANAGER, approver=OTHER_MANAGER, opened_by=MANAGER)
    after = merged(closed(MANAGER), other, with_second_manager(21))
    assert after.flags == [] and standing_count(after) == RECOUNTED
    assert recounted_alone(after) == []


def test_a_self_allowed_recount_reads_as_its_own_approval() -> None:
    close = shift_close(1200, RECOUNTED, by=MANAGER).model_copy(
        update={"recount_reason": "x", "authorized_by": MANAGER}
    )
    assert recount_approval(close, MANAGER, STAFF) is RecountApproval.self_approved
    cashier = close.model_copy(update={"by": CASHIER, "authorized_by": CASHIER})
    assert recount_approval(cashier, CASHIER, STAFF) is RecountApproval.not_allowed
