"""#2001 (proposed, recommended default "unir-con-descuento"): a join into a bill with a discount
on the whole of it.

Mesa 5's bill has a 10 % discount on all of it, given by the manager at second 10. At second 20 a
waiter joins Mesa 4's bill into it (contract 5.3 rule 17): the copies of Mesa 4's dishes come in
under that 10 %, which nobody gave for them. The join is a `pos.discount` act: whoever joins holds
it, or a manager's PIN signs the bill's `merged_in` event; else the bill is held
`permission_missing`, never refused. A discount given after the join, or taken off, ends it.
"""

from dataclasses import replace
from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    LOC,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    discount,
    event,
    line,
    order,
    pin_session,
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushEntity, PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_order, merge_push

KNOWS = replace(CTX, staff=STAFF)
CHECKED = replace(KNOWS, device_id=DEVICE0, proof_keys=PROOF_KEYS)
JOIN_T = 20


def _joined(
    *,
    discount_t: float | None = 10,
    by: UUID = WAITER,
    authorized_by: UUID | None = None,
    proof: str | None = None,
    line_count: Any = 1,
) -> p.Order:
    """Mesa 5's bill after the join: its own taco, the copy of Mesa 4's taco, its `merged_in`."""
    joined = event(2, "merged_in", t=JOIN_T, by=by, authorized_by=authorized_by)
    data: dict[str, Any] = {"from_order_id": str(uid(9, 2)), "cycle": 0}
    if line_count is not None:
        data["line_count"] = line_count
    joined = joined.model_copy(update={"data": data, "authorization_proof": proof})
    return order(
        [line(1, t=1), line(2, t=JOIN_T)],
        events=[event(1, "opened"), joined],
        discount=None if discount_t is None else discount(t=discount_t),
        t=JOIN_T,
    )


def _flags(document: p.Order) -> list[SyncFlag]:
    merged = merge_order(None, document, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def test_a_waiter_s_join_into_a_discounted_bill_is_held_for_a_manager() -> None:
    assert _flags(_joined()) == [SyncFlag.permission_missing]
    assert _flags(_joined(by=CASHIER)) == [SyncFlag.permission_missing]


def test_a_join_by_someone_who_may_discount_or_with_a_manager_s_pin_is_clean() -> None:
    assert _flags(_joined(by=MANAGER)) == []
    assert _flags(_joined(authorized_by=MANAGER)) == []
    # An authorizer who may not discount allows nothing.
    assert _flags(_joined(authorized_by=CASHIER)) == [SyncFlag.permission_missing]


def test_a_discount_given_after_the_join_or_none_at_all_holds_nothing() -> None:
    assert _flags(_joined(discount_t=JOIN_T + 5)) == []
    assert _flags(_joined(discount_t=None)) == []
    # Given at the very instant of the join: the join may have come after it.
    assert _flags(_joined(discount_t=JOIN_T)) == [SyncFlag.permission_missing]


def test_a_carry_that_brings_no_dish_is_no_join_under_the_discount() -> None:
    """A take-off carried onto the bill (#1447) writes a `merged_in` with `line_count` 0."""
    assert _flags(_joined(line_count=0)) == []
    # An old tablet's join with no count, or a count that is not a number, still counts.
    assert _flags(_joined(line_count=None)) == [SyncFlag.permission_missing]
    assert _flags(_joined(line_count="0")) == [SyncFlag.permission_missing]


def test_taking_the_discount_off_after_the_join_ends_the_hold() -> None:
    held = merge_order(None, _joined(), KNOWS).document
    assert held is not None and held.flags == [SyncFlag.permission_missing]
    off = _joined(discount_t=None).model_copy(
        update={
            "changed_at": held.changed_at.model_copy(update={"discount": at(JOIN_T + 30)}),
            "updated_at": at(JOIN_T + 30),
        }
    )
    assert merge_order(held, off, KNOWS).result.flags == []


def test_the_manager_s_pin_on_the_join_is_checked_like_any_event_s() -> None:
    """The tablet signs the `merged_in` event (section 5.7): its id, kind, order, cycle, instant."""
    ana = pin_session(1, WAITER, t=0)
    # The server holds the bill with its discount (another tablet pushed it before the join).
    before = order([line(1, t=1)], events=[event(1, "opened")], discount=discount(t=10), t=10)
    held = merge_order(None, before, KNOWS).document
    assert held is not None
    stored = StoredDocuments(orders={held.id: held}, pin_sessions={ana.id: ana})
    proof = authorization(
        MANAGER,
        "event",
        uid(7, 2),
        t=JOIN_T,
        event_kind="merged_in",
        order_id=uid(9, 1),
        cycle=0,
    )

    def pushed(document: p.Order) -> list[SyncFlag]:
        request = PushRequest(
            device_id=DEVICE0,
            location_id=LOC,
            sent_at=at(JOIN_T),
            pin_sessions=as_json([ana]),
            orders=as_json([document]),
        )
        results = merge_push(request, stored, CHECKED).results
        [mine] = [r for r in results if r.entity is PushEntity.order]
        assert mine.outcome is not PushOutcome.rejected, mine.message
        return mine.flags

    assert pushed(_joined()) == [SyncFlag.permission_missing]
    assert pushed(_joined(authorized_by=MANAGER, proof=proof)) == []
    forged = authorization(MANAGER, "event", uid(7, 2), t=JOIN_T, event_kind="cancelled",
                           order_id=uid(9, 1))  # fmt: skip
    assert pushed(_joined(authorized_by=MANAGER, proof=forged)) == [SyncFlag.identity_unverified]
