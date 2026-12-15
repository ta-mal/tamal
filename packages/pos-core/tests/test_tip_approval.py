"""#858 (proposed): a tip over 30 % of the check needs a manager's PIN.

The cashier takes a 1,000 centavo check with a 400 centavo tip. With a manager's proof for that
payment and tip the sale is stored clean; without it, or with a proof that does not check, or from
someone who may not allow it, it is stored and flagged. Nothing is ever refused.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    authorization,
    check,
    line,
    order,
    payment,
    pin_session,
    reversal,
    void,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.flags import big_tip_checks, order_staff
from tamal_pos_core.identity import new_acts_of_order

CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)],
)


def tipped(
    tip: int,
    *,
    n: int = 1,
    approved_by: UUID | None = None,
    proof_for: UUID | None = None,
    proof_who: UUID | None = None,
    proof_tip: int | None = None,
    proof_t: float = 0,
    t: float = 0,
    by: UUID = CASHIER,
) -> p.Payment:
    """A payment of 100 pesos (the whole check) with `tip`, allowed by `approved_by` with a proof
    made by `proof_who` (the approver when None) for `proof_for` (the payment when None)."""
    base = payment(n, 1000, tip=tip, t=t).model_copy(update={"created_by": by})
    if approved_by is None:
        return base
    proof = authorization(
        proof_who or approved_by,
        "tip",
        proof_for or base.id,
        t=proof_t,
        price=proof_tip if proof_tip is not None else tip,
    )
    approval = p.TipApproval(authorized_by=approved_by, authorization_proof=proof)
    return base.model_copy(update={"tip_approval": approval})


def flags(*payments: p.Payment, ctx: object = CHECKED) -> list[SyncFlag]:
    document = order([line(1, 1000)], payments=list(payments))
    merged = merge_order(None, document, ctx)  # type: ignore[arg-type]
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def test_a_tip_up_to_30_percent_needs_nobody() -> None:
    assert flags(tipped(300)) == []
    assert flags(tipped(0)) == []


def test_a_big_tip_without_a_manager_is_stored_and_flagged_permission_missing() -> None:
    assert flags(tipped(301)) == [SyncFlag.permission_missing]


def test_a_big_tip_with_a_managers_proof_goes_through_clean() -> None:
    assert flags(tipped(400, approved_by=MANAGER)) == []


def test_the_tips_of_a_check_add_up() -> None:
    """Two tips of 20 % each are 40 % of the check: the second one is the big one."""
    first = payment(1, 500, tip=200, t=0).model_copy(update={"created_by": CASHIER})
    second = payment(2, 500, tip=200, t=1).model_copy(update={"created_by": CASHIER})
    assert flags(first, second) == [SyncFlag.permission_missing]


def test_a_proof_for_another_tip_does_not_check() -> None:
    wrong = tipped(400, approved_by=MANAGER, proof_tip=300)
    assert flags(wrong) == [SyncFlag.identity_unverified]


def test_a_proof_for_another_payment_does_not_check() -> None:
    wrong = tipped(400, approved_by=MANAGER, proof_for=UUID(int=999))
    assert flags(wrong) == [SyncFlag.identity_unverified]


def test_a_proof_typed_by_someone_else_does_not_check() -> None:
    wrong = tipped(400, approved_by=MANAGER, proof_who=CASHIER)
    assert flags(wrong) == [SyncFlag.identity_unverified]


def test_an_approver_without_the_permission_is_permission_missing() -> None:
    assert flags(tipped(400, approved_by=WAITER)) == [SyncFlag.permission_missing]


def test_a_cashier_who_may_discount_needs_no_approval() -> None:
    staff = dict(STAFF)
    staff[CASHIER] = STAFF[MANAGER]
    assert flags(tipped(400), ctx=replace(CHECKED, staff=staff)) == []


def test_a_reversed_payment_is_left_out_of_the_sum() -> None:
    first = payment(1, 500, tip=200, t=0).model_copy(update={"reversal": reversal(5)})
    second = payment(2, 500, tip=200, t=1)
    document = order([line(1, 1000)], payments=[first, second])
    assert big_tip_checks(document, STAFF) == set()
    live = payment(1, 500, tip=200, t=0)
    document = order([line(1, 1000)], payments=[live, second])
    assert big_tip_checks(document, STAFF) == {live.check_id}


def test_the_checks_of_an_order_are_judged_each_on_its_own() -> None:
    one = payment(1, 500, tip=200, check_n=1)
    two = payment(2, 500, tip=100, check_n=2)
    both = order([line(1, 500), line(2, 500, check_n=2)], checks=[check(1), check(2)])
    document = both.model_copy(update={"payments": [one, two]})
    assert big_tip_checks(document, STAFF) == {one.check_id}


def test_the_approval_is_a_person_the_order_names() -> None:
    document = order([line(1, 1000)], payments=[tipped(400, approved_by=MANAGER)])
    assert MANAGER in order_staff(document)
    acts = new_acts_of_order(None, document)
    assert any(act.subject == "tip" and act.authorized_by == MANAGER for act in acts)


# TM-888: the result does not depend on the clocks, on the order of the list or on who arrived
# first, and the check's total is the one it had when it was paid.


def pair(n: int, tip: int, *, t: float, approved: bool, amount: int = 500) -> p.Payment:
    """Half of a 1,000 centavo check: the cashier's own or one a manager allowed."""
    base = tipped(tip, n=n, t=t, proof_t=t, approved_by=MANAGER if approved else None)
    return base.model_copy(update={"amount": amount})


def test_tablets_with_clocks_apart_do_not_flag_the_wrong_payment() -> None:
    """The manager allowed the 20 % tip of one half; the cashier's own 20 % is the other. The
    sum is 40 % whichever half is stamped first, and the allowed one covers it."""
    for allowed_t, own_t in ((0, 5), (5, 0), (3, 3)):
        allowed = pair(1, 200, t=allowed_t, approved=True)
        own = pair(2, 200, t=own_t, approved=False)
        assert flags(allowed, own) == [], (allowed_t, own_t)
        assert flags(own, allowed) == [], (allowed_t, own_t)


def test_tips_nobody_allowed_are_flagged_whatever_the_clocks() -> None:
    """Three 15 % tips with no approval, and a manager's 10 % one: the 45 % nobody allowed
    is over 30 % however the four are stamped or listed."""
    for stamps in ((0, 1, 2, 3), (3, 2, 1, 0), (1, 1, 1, 1), (2, 0, 3, 1)):
        parts = [
            pair(1, 150, t=stamps[0], approved=False, amount=300),
            pair(2, 150, t=stamps[1], approved=False, amount=300),
            pair(3, 150, t=stamps[2], approved=False, amount=200),
            pair(4, 100, t=stamps[3], approved=True, amount=200),
        ]
        for listed in (parts, parts[::-1], parts[1:] + parts[:1]):
            assert flags(*listed) == [SyncFlag.permission_missing], stamps


def test_the_arrival_order_of_two_devices_does_not_matter() -> None:
    allowed = pair(1, 200, t=1, approved=True)
    own = pair(2, 200, t=9, approved=False)
    ends = []
    for first, second in ((allowed, own), (own, allowed)):
        stored = merge_order(None, order([line(1, 1000)], payments=[first]), CHECKED).document
        merged = merge_order(stored, order([line(1, 1000)], payments=[second]), CHECKED)
        ends.append(merged.result.flags)
    assert ends == [[], []]


def test_a_tip_that_was_fine_when_paid_is_fine_after_the_check_shrinks() -> None:
    """Paid 1,000 with a 300 tip (30 %), then a line of 400 was voided: the check is 600 now,
    and the tip is 50 % of that. It was 30 % of the check when it was taken."""
    gone = line(2, 400).model_copy(update={"void": void(1)})
    document = order([line(1, 600), gone], payments=[tipped(300)])
    merged = merge_order(None, document, CHECKED)
    assert SyncFlag.permission_missing not in merged.result.flags
    # paid more than the check holds now: a person looks, as before
    assert SyncFlag.sync_conflict in merged.result.flags


def test_a_tip_that_was_not_fine_stays_flagged_when_the_check_shrinks() -> None:
    """The floor is what was paid on the check, so a 50 % tip stays big: 500 of 1,000."""
    gone = line(2, 400).model_copy(update={"void": void(1)})
    document = order([line(1, 600), gone], payments=[tipped(500)])
    merged = merge_order(None, document, CHECKED)
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_check_paid_only_in_part_has_no_floor_yet() -> None:
    """Pinned, #888 stays open: 500 paid with a 300 tip (30 %) on a 1,000 check, then 400 is
    voided, so the tip is 50 % of the 600 left. Only a total on the payment could tell."""
    gone = line(2, 400).model_copy(update={"void": void(1)})
    document = order(
        [line(1, 600), gone], payments=[tipped(300).model_copy(update={"amount": 500})]
    )
    assert big_tip_checks(document, STAFF) == {document.checks[0].id}


def test_the_check_tip_the_tablet_shows_leaves_out_a_reversed_payment() -> None:
    """`check.totals.tip` (what the tablet reads) is the sum of the live tips the server judges."""
    first = payment(1, 500, tip=200, t=0).model_copy(update={"reversal": reversal(5)})
    second = payment(2, 500, tip=200, t=1)
    document = order([line(1, 1000)], payments=[first, second])
    assert document.checks[0].totals.tip == 200
    assert big_tip_checks(document, STAFF) == set()
