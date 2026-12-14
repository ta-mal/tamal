"""#750 (proposed): a manager's PIN allows an open price under the dish's floor.

The waiter rings the fish of the day at 100 pesos, under its own floor of 150. With a manager's
proof for exactly that line (`price_approval`) the server stores the sale without `price_changed`;
without it, with a proof that does not check, or from someone who may not allow it, the line is
held as before. Nothing is ever refused.
"""

from dataclasses import replace
from decimal import Decimal as D
from uuid import UUID

from pos_documents import (
    CTX,
    DEVICE0,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    line,
    order,
    pin_session,
)
from test_flags_price import FISH, PRICES

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

ANA = pin_session(1, WAITER, t=0)
CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    pin_sessions=[ANA],
    menu_item_ids=[FISH],
    menu_prices=replace(PRICES, min_price={FISH: 15000}),
)
CASHIER = UUID(int=12)


def approved(
    price: int = 10000,
    *,
    who: UUID = MANAGER,
    proof_for: UUID | None = None,
    proof_who: UUID | None = None,
    proof_t: float = 0,
    proof_price: int | None = None,
    qty: str = "1",
) -> p.OrderLine:
    """The fish rung at `price`, allowed by `who` with a proof made for `proof_for` (the line
    itself when None), by `proof_who` (`who` when None), at second `proof_t`."""
    base = line(1, price, qty, item=1)
    proof = authorization(
        proof_who or who,
        "line_price",
        proof_for or base.id,
        t=proof_t,
        price=proof_price if proof_price is not None else price,
    )
    approval = p.LinePriceApproval(at=at(0), authorized_by=who, authorization_proof=proof)
    return base.model_copy(update={"price_approval": approval})


def flags(document: p.Order, ctx: object = CHECKED) -> list[SyncFlag]:
    merged = merge_order(None, document, ctx)  # type: ignore[arg-type]
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


def test_an_unapproved_price_under_the_floor_is_still_held() -> None:
    assert flags(order([line(1, 10000, item=1)])) == [SyncFlag.price_changed]


def test_a_price_under_the_floor_with_a_managers_proof_goes_through_unflagged() -> None:
    assert flags(order([approved()])) == []
    assert flags(order([approved(100)])) == []  # down to the 1 peso floor
    # #791 (proposed): not under it; an approval lifts the dish's own floor only
    assert flags(order([approved(99)])) == [SyncFlag.price_changed]
    assert flags(order([approved(1)])) == [SyncFlag.price_changed]


def test_the_approval_is_kept_on_the_stored_line() -> None:
    merged = merge_order(None, order([approved()]), CHECKED)
    assert merged.document is not None
    sent = approved().price_approval
    assert sent is not None
    assert merged.document.lines[0].price_approval == sent.model_copy(
        update={"server_verified": True}
    )


def test_a_proof_for_another_line_instant_or_person_does_not_count() -> None:
    other_line = UUID(int=999)
    assert flags(order([approved(proof_for=other_line)])) == [
        SyncFlag.identity_unverified,
        SyncFlag.price_changed,
    ]
    assert flags(order([approved(proof_t=5)])) == [
        SyncFlag.identity_unverified,
        SyncFlag.price_changed,
    ]
    # the manager's name on a proof only the waiter's PIN could make
    assert flags(order([approved(proof_who=WAITER)])) == [
        SyncFlag.identity_unverified,
        SyncFlag.price_changed,
    ]


def test_a_void_proof_is_no_price_proof() -> None:
    base = line(1, 10000, item=1)
    proof = authorization(MANAGER, "void", base.id)
    approval = p.LinePriceApproval(at=at(0), authorized_by=MANAGER, authorization_proof=proof)
    held = base.model_copy(update={"price_approval": approval})
    assert SyncFlag.price_changed in flags(order([held]))


def test_someone_who_may_not_discount_cannot_allow_a_low_price() -> None:
    low = approved(who=CASHIER)
    assert SyncFlag.price_changed in flags(order([low]))


def test_the_approval_covers_the_price_only() -> None:
    """A part of a plate, a line that charges nothing, a wrong tax rate: still held."""
    assert flags(order([approved(qty="0.5")])) == [SyncFlag.price_changed]
    assert flags(order([approved(0)])) == [SyncFlag.price_changed]
    # #791 (proposed): nor a line that charges under 1 peso in all (50 grams of a 100 peso kilo)
    weighed = replace(
        CHECKED, menu_prices=replace(PRICES, min_price={FISH: 15000}, by_weight=frozenset({FISH}))
    )
    assert flags(order([approved(10000, qty="0.005")]), weighed) == [SyncFlag.price_changed]
    wrong_rate = approved().model_copy(update={"tax_rate": D("0.08")})
    rated = replace(PRICES, min_price={FISH: 15000}, tax_rate_on=lambda *_: D("0.16"))
    taxed = replace(CHECKED, menu_prices=rated)
    assert flags(order([wrong_rate]), taxed) == [SyncFlag.price_changed]


def test_an_approval_on_a_line_at_or_over_the_floor_changes_nothing() -> None:
    assert flags(order([approved(15000)])) == []


def test_an_approval_does_not_excuse_another_lines_price() -> None:
    other = line(2, 10000, item=1)
    assert flags(order([approved(), other])) == [SyncFlag.price_changed]


def test_when_the_server_checks_no_proofs_the_approval_is_taken_as_given() -> None:
    unchecked = replace(CHECKED, proof_keys=CTX.proof_keys, pin_sessions=[])
    assert flags(order([approved(proof_for=UUID(int=999))]), unchecked) == []


def test_a_proof_for_another_price_does_not_count() -> None:
    """#791 (proposed): the proof signs the price, so 100 pesos allowed is not 1 peso rung."""
    assert flags(order([approved(100, proof_price=10000)])) == [
        SyncFlag.identity_unverified,
        SyncFlag.price_changed,
    ]


DEVICE1 = UUID(int=21)


def test_an_approved_line_is_not_held_when_another_device_clears_unknown_menu_item() -> None:
    """#791 (proposed): the line was rung on device 0; the push that clears `unknown_menu_item`
    comes from device 1 and checks the line again. The server proved the approval when it first
    received it; its proof is device 0's and would fail against device 1."""
    first = merge_order(None, order([approved()]), replace(CHECKED, menu_item_ids=[]))
    assert first.document is not None
    assert SyncFlag.unknown_menu_item in first.result.flags
    assert SyncFlag.identity_unverified not in first.result.flags
    second = merge_order(first.document, order([approved()]), replace(CHECKED, device_id=DEVICE1))
    assert second.result.outcome is not PushOutcome.rejected
    assert second.result.flags == []


def test_an_approval_that_did_not_check_stays_held_when_another_device_checks_again() -> None:
    bad = approved(proof_for=UUID(int=999))
    first = merge_order(None, order([bad]), replace(CHECKED, menu_item_ids=[]))
    assert first.document is not None
    assert SyncFlag.identity_unverified in first.result.flags
    second = merge_order(first.document, order([bad]), replace(CHECKED, device_id=DEVICE1))
    assert SyncFlag.price_changed in second.result.flags


def _stored_approval(document: p.Order | None) -> p.LinePriceApproval:
    assert document is not None
    approval = document.lines[0].price_approval
    assert approval is not None
    return approval


def test_a_good_approval_stands_when_another_line_of_the_order_is_unproven() -> None:
    """#796 (proposed): the trust is per line. Line 2 was rung by someone with no PIN session, so
    the order is `identity_unverified`; line 1's approval was proven when received, so the push
    that clears `unknown_menu_item` from another device does not hold it."""
    stranger = line(2, 15000, item=1, by=CASHIER)
    both = order([approved(), stranger])
    first = merge_order(None, both, replace(CHECKED, menu_item_ids=[]))
    assert first.document is not None
    assert SyncFlag.identity_unverified in first.result.flags
    second = merge_order(first.document, both, replace(CHECKED, device_id=DEVICE1))
    assert SyncFlag.price_changed not in second.result.flags


def test_the_server_marks_the_approval_it_proved_and_only_that() -> None:
    good = merge_order(None, order([approved()]), CHECKED)
    assert _stored_approval(good.document).server_verified is True
    bad = merge_order(None, order([approved(proof_for=UUID(int=999))]), CHECKED)
    assert _stored_approval(bad.document).server_verified is False


def test_a_device_cannot_mark_its_own_approval_verified() -> None:
    forged = approved(proof_for=UUID(int=999))
    assert forged.price_approval is not None
    forged = forged.model_copy(
        update={
            "price_approval": forged.price_approval.model_copy(update={"server_verified": True})
        }
    )
    first = merge_order(None, order([forged]), replace(CHECKED, menu_item_ids=[]))
    assert _stored_approval(first.document).server_verified is False
    second = merge_order(first.document, order([forged]), replace(CHECKED, device_id=DEVICE1))
    assert SyncFlag.price_changed in second.result.flags


def test_a_later_push_cannot_raise_the_mark_of_a_stored_line() -> None:
    bad = approved(proof_for=UUID(int=999))
    first = merge_order(None, order([bad]), CHECKED)
    assert bad.price_approval is not None
    forged = bad.model_copy(
        update={"price_approval": bad.price_approval.model_copy(update={"server_verified": True})}
    )
    second = merge_order(first.document, order([forged]), CHECKED)
    assert _stored_approval(second.document).server_verified is False
