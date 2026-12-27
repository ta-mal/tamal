"""#175 review round 1 (proposed, "recontar-pin"): the holes the skeptic and security reviews
found around the closer's recount.

- A close the closer dates before their own kept close (only a modified tablet sends one) becomes
  the kept close, as "the earliest close" keeps any order of arrival the same, but the shift is
  held and flagged `permission_missing`.
- A recount the server takes as the first close (it arrived before the count it follows) has its
  manager's proof checked, and with no manager it is flagged `permission_missing` like any other.
- A recount whose reason the server masks (a card number in it) is checked against the words the
  manager saw.

Money in centavos: 150000 is $1,500.00.
"""

from pos_documents import CASHIER, MANAGER, shift, shift_close
from test_recount_pin_175 import (
    FIRST,
    RECOUNTED,
    closed,
    counts,
    ctx,
    merged,
    recount,
    recount_proof,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import standing_count


def test_a_close_the_closer_dates_before_their_own_is_held_and_flagged_in_any_order() -> None:
    first = closed()  # counted at minute 10
    earlier = shift(t=300, close=shift_close(300, RECOUNTED, by=CASHIER))
    after = merged(first, earlier, ctx(21))
    # the earliest close is kept (set once, any order ends the same), but the closer changed a
    # count they had seen with no manager's PIN: held and flagged for a person, who sees both
    assert {SyncFlag.permission_missing, SyncFlag.sync_conflict} <= set(after.flags)
    assert counts(after) == [FIRST, RECOUNTED]
    other_way = merged(merged(None, earlier, ctx(1)), closed_alone(), ctx(21))
    assert other_way.close == after.close
    assert {SyncFlag.permission_missing, SyncFlag.sync_conflict} <= set(other_way.flags)


def test_a_recount_dated_before_the_kept_close_is_flagged() -> None:
    first = closed()
    after = merged(first, recount(CASHIER, t=300), ctx(21))
    assert {SyncFlag.permission_missing, SyncFlag.sync_conflict} <= set(after.flags)
    assert counts(after) == [FIRST, RECOUNTED]


def test_a_recount_taken_as_the_first_close_has_its_proof_checked() -> None:
    opened = merged(None, shift(), ctx(1))
    forged = recount(CASHIER, approver=MANAGER, proof=recount_proof(MANAGER, shift_close(9, 1)))
    after = merged(opened, forged, ctx(21))
    assert SyncFlag.identity_unverified in after.flags
    # and pushed whole, with nothing on the server yet
    alone = merge_new(forged)
    assert SyncFlag.identity_unverified in alone.flags


def test_a_recount_taken_as_the_first_close_needs_the_pin_too() -> None:
    opened = merged(None, shift(), ctx(1))
    after = merged(opened, recount(CASHIER), ctx(21))
    assert SyncFlag.permission_missing in after.flags
    approved = merged(opened, recount(CASHIER, approver=MANAGER), ctx(21))
    assert SyncFlag.permission_missing not in approved.flags
    assert SyncFlag.identity_unverified not in approved.flags


def test_a_masked_reason_is_checked_against_the_words_the_manager_saw() -> None:
    first = closed()
    pushed = recount(CASHIER)
    assert pushed.close is not None
    typed = pushed.close.model_copy(update={"recount_reason": "Era la tarjeta 4111111111111111"})
    signed = typed.model_copy(
        update={"authorized_by": MANAGER, "authorization_proof": recount_proof(MANAGER, typed)}
    )
    after = merged(first, pushed.model_copy(update={"close": signed}), ctx(21))
    assert SyncFlag.reference_redacted in after.flags  # the card number is masked
    assert SyncFlag.identity_unverified not in after.flags
    assert SyncFlag.permission_missing not in after.flags
    assert standing_count(after) == RECOUNTED


def merge_new(pushed: p.Shift) -> p.Shift:
    return merged(None, pushed, ctx(21))


def closed_alone() -> p.Shift:
    """The cashier's close at minute 10 as her tablet pushes it."""
    return shift(t=600, close=shift_close(600, FIRST, by=CASHIER))
