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
    line,
    order,
    payment,
    pin_session,
    reversal,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.flags import big_tips, order_staff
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
    assert big_tips(order([line(1, 1000)], payments=[first, second])) == []
    live = payment(1, 500, tip=200, t=0)
    assert big_tips(order([line(1, 1000)], payments=[live, second])) == [second]


def test_the_payment_that_crosses_30_percent_is_the_later_one() -> None:
    early = payment(1, 500, tip=200, t=0)
    late = payment(2, 500, tip=200, t=1)
    # given in either order, the one taken later is the big one
    assert big_tips(order([line(1, 1000)], payments=[late, early])) == [late]


def test_the_approval_is_a_person_the_order_names() -> None:
    document = order([line(1, 1000)], payments=[tipped(400, approved_by=MANAGER)])
    assert MANAGER in order_staff(document)
    acts = new_acts_of_order(None, document)
    assert any(act.subject == "tip" and act.authorized_by == MANAGER for act in acts)
