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
    priced,
    uid,
    void,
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
    copy: str = "live",
    automatic: bool = False,
    given: p.Discount | None = None,
) -> p.Order:
    """Mesa 5's bill after the join: its own taco, the copy of Mesa 4's taco (`copy`: "live",
    "voided" since, or "none": a take-off carried onto the bill, #1447), its `merged_in`."""
    joined = event(2, "merged_in", t=JOIN_T, by=by, authorized_by=authorized_by)
    data: dict[str, Any] = {"from_order_id": str(uid(9, 2)), "line_count": 1, "cycle": 0}
    if automatic:
        data["automatic"] = True
    joined = joined.model_copy(update={"data": data, "authorization_proof": proof})
    copies = {
        "live": [line(2, t=JOIN_T)],
        "voided": [line(2, t=JOIN_T).model_copy(update={"void": void(JOIN_T + 1)})],
        "none": [],
    }[copy]
    return order(
        [line(1, t=1), *copies],
        events=[event(1, "opened"), joined],
        discount=given or (None if discount_t is None else discount(t=discount_t)),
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


def test_a_join_that_brought_no_live_dish_is_no_join_under_the_discount() -> None:
    """A take-off carried onto the bill (#1447) adds no line; a copy taken off since costs
    nothing under the discount (a void of an unsent line needs nobody)."""
    assert _flags(_joined(copy="none")) == []
    assert _flags(_joined(copy="voided")) == []


def test_a_change_of_extras_on_a_joined_dish_keeps_the_join_held() -> None:
    """#1831 with #2001: "Cambiar extras" on a sent copy (+ $1.00 of extras: no PIN, no
    `pos.void`) is still the dish the join brought; it must not end the hold."""
    sent = at(JOIN_T + 1)
    copy = line(2, t=JOIN_T).model_copy(update={"sent_at": sent})
    change = p.LineVoid(
        at=at(JOIN_T + 2), by=WAITER, reason_code=p.CHANGE_EXTRAS_REASON, was_prepared=False
    )
    new = line(3, price=1100, t=JOIN_T + 2).model_copy(update={"sent_at": sent})
    document = _joined()
    document = priced(
        document.model_copy(
            update={"lines": [document.lines[0], copy.model_copy(update={"void": change}), new]}
        )
    )
    assert _flags(document) == [SyncFlag.permission_missing]
    # And through a change of that change.
    again = p.LineVoid(
        at=at(JOIN_T + 3), by=WAITER, reason_code=p.CHANGE_EXTRAS_REASON, was_prepared=False
    )
    newer = line(4, price=1200, t=JOIN_T + 3).model_copy(update={"sent_at": sent})
    chained = priced(
        document.model_copy(
            update={"lines": [*document.lines[:2], new.model_copy(update={"void": again}), newer]}
        )
    )
    assert _flags(chained) == [SyncFlag.permission_missing]
    # Someone who may discount clears it, as for any join.
    assert _flags(chained.model_copy(update={"events": _joined(by=MANAGER).events})) == []


def test_an_amount_off_the_bill_is_not_widened_by_a_join() -> None:
    """An amount is at most what was given, whatever the bill holds: only a percentage or a
    courtesy covers the dishes that come in."""
    amount = p.Discount(
        kind=p.DiscountKind.amount, amount=500, reason_code="promo", at=at(10), by=MANAGER
    )
    assert _flags(_joined(given=amount)) == []
    courtesy = p.Discount(kind=p.DiscountKind.courtesy, reason_code="promo", at=at(10), by=MANAGER)
    assert _flags(_joined(given=courtesy)) == [SyncFlag.permission_missing]


def test_a_tablet_s_own_automatic_join_is_not_held() -> None:
    """`automatic`: a tablet's fold of two bills one party opened on one table (#1259, #1271;
    it never folds a discounted bill, so the discount came from another tablet, for that party),
    or its rescue of its own dishes left on a bill folded away (#1268)."""
    assert _flags(_joined(automatic=True)) == []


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
