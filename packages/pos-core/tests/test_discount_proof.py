"""#847 (proposed): a manager's proof of a discount signs its kind and value.

A waiter gives a 5 % discount with a manager's PIN. A device that turns it into 50 %, into an
amount or into a courtesy keeps the proof, and it no longer checks: the sale is stored and flagged
`identity_unverified`, never refused. Order and line discounts both.
"""

from dataclasses import replace
from decimal import Decimal as D
from uuid import UUID

import pytest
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
    discount,
    line,
    order,
    pin_session,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.identity import all_proven, new_acts_of_order

CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)],
)
LINE_ID = line(1).id
ORDER_ID = order([line(1)]).id


def given(percent: str = "5", *, kind: str = "percent", amount: int | None = None) -> p.Discount:
    """What the waiter gave, with the manager's name and no proof yet."""
    base = discount(percent, authorized_by=MANAGER, by=WAITER)
    if kind == "amount":
        return base.model_copy(
            update={"kind": p.DiscountKind.amount, "percent": None, "amount": amount}
        )
    if kind == "courtesy":
        return base.model_copy(update={"kind": p.DiscountKind.courtesy, "percent": None})
    return base


def proven(
    thing: p.Discount, subject: str, subject_id: UUID, *, allowed: p.Discount | None = None
) -> p.Discount:
    """`thing` with the proof of the manager's PIN for `allowed` (`thing` itself when None)."""
    proof = authorization(MANAGER, subject, subject_id, allowed=allowed or thing)
    return thing.model_copy(update={"authorization_proof": proof})


MANAGER_IN = replace(CHECKED, pin_sessions=[*CHECKED.pin_sessions, pin_session(3, MANAGER, t=0)])


def flags(subject: str, thing: p.Discount, ctx: object = CHECKED) -> list[SyncFlag]:
    if subject == "line_discount":
        document = order([line(1).model_copy(update={"discount": thing})])
    else:
        document = order([line(1)], discount=thing)
    merged = merge_order(None, document, ctx)  # type: ignore[arg-type]
    assert merged.result.outcome is not PushOutcome.rejected
    return merged.result.flags


SUBJECTS = [("line_discount", LINE_ID), ("order_discount", ORDER_ID)]


@pytest.mark.parametrize(("subject", "target"), SUBJECTS)
def test_a_proof_for_the_discount_given_goes_through_clean(subject: str, target: UUID) -> None:
    for thing in (given("5"), given(kind="amount", amount=1500), given(kind="courtesy")):
        if subject == "order_discount" and thing.kind is p.DiscountKind.courtesy:
            continue  # a courtesy is for one dish
        assert flags(subject, proven(thing, subject, target)) == []


@pytest.mark.parametrize(("subject", "target"), SUBJECTS)
def test_a_proof_for_5_percent_does_not_allow_50_percent(subject: str, target: UUID) -> None:
    bigger = proven(given("50"), subject, target, allowed=given("5"))
    assert flags(subject, bigger) == [SyncFlag.identity_unverified]


@pytest.mark.parametrize(("subject", "target"), SUBJECTS)
def test_a_proof_for_a_percent_does_not_allow_an_amount(subject: str, target: UUID) -> None:
    other = proven(given(kind="amount", amount=500), subject, target, allowed=given("5"))
    assert flags(subject, other) == [SyncFlag.identity_unverified]


def test_a_proof_for_a_percent_does_not_allow_a_courtesy() -> None:
    free = proven(given(kind="courtesy"), "line_discount", LINE_ID, allowed=given("5"))
    assert flags("line_discount", free) == [SyncFlag.identity_unverified]


def test_a_proof_for_an_amount_does_not_allow_a_bigger_amount() -> None:
    bigger = proven(
        given(kind="amount", amount=9000),
        "line_discount",
        LINE_ID,
        allowed=given(kind="amount", amount=900),
    )
    assert flags("line_discount", bigger) == [SyncFlag.identity_unverified]


def test_the_same_percent_spelled_another_way_is_the_same_value() -> None:
    thing = given("5").model_copy(update={"percent": D("5.0000")})
    assert flags("line_discount", proven(thing, "line_discount", LINE_ID, allowed=given("5"))) == []


def test_a_discount_proof_made_for_a_line_is_not_one_for_the_order() -> None:
    thing = proven(given("5"), "line_discount", LINE_ID)
    assert flags("order_discount", thing) == [SyncFlag.identity_unverified]


def test_a_person_who_may_discount_needs_no_proof_and_signs_nothing() -> None:
    mine = discount("50", by=MANAGER)
    assert flags("line_discount", mine, MANAGER_IN) == []


# #920 (proposed): the proof also signs the reason and the note ---------------------------------


def with_text(thing: p.Discount, **text: str | None) -> p.Discount:
    return thing.model_copy(update=text)


@pytest.mark.parametrize(("subject", "target"), SUBJECTS)
def test_a_proof_for_one_reason_does_not_allow_another(subject: str, target: UUID) -> None:
    asked = with_text(given("5"), reason_code="regular_customer")
    edited = with_text(asked, reason_code="owner_friend")
    assert flags(subject, proven(asked, subject, target)) == []
    assert flags(subject, proven(edited, subject, target, allowed=asked)) == [
        SyncFlag.identity_unverified
    ]


@pytest.mark.parametrize(("subject", "target"), SUBJECTS)
def test_a_proof_for_one_note_does_not_allow_another_or_none(subject: str, target: UUID) -> None:
    asked = with_text(given("5"), note="Cumpleaños de Ana")
    assert flags(subject, proven(asked, subject, target)) == []
    for other in ("Cumpleaños de Eva", None):
        edited = with_text(asked, note=other)
        assert flags(subject, proven(edited, subject, target, allowed=asked)) == [
            SyncFlag.identity_unverified
        ]
    plain = given("5")
    added = with_text(plain, note="x")
    assert flags(subject, proven(added, subject, target, allowed=plain)) == [
        SyncFlag.identity_unverified
    ]


def test_a_courtesy_reason_cannot_be_edited_after_the_proof() -> None:
    asked = with_text(given(kind="courtesy"), reason_code="staff_meal")
    edited = with_text(asked, reason_code="promo")
    assert flags("line_discount", proven(edited, "line_discount", LINE_ID, allowed=asked)) == [
        SyncFlag.identity_unverified
    ]


def test_a_note_with_a_line_feed_cannot_pass_for_another_reason() -> None:
    asked = with_text(given("5"), reason_code="promo", note="a\npromo")
    other = with_text(given("5"), reason_code="a", note="promo")
    assert flags("line_discount", proven(other, "line_discount", LINE_ID, allowed=asked)) == [
        SyncFlag.identity_unverified
    ]


@pytest.mark.parametrize(("subject", "target"), SUBJECTS)
def test_a_masked_note_is_no_new_act_on_the_next_push(subject: str, target: UUID) -> None:
    """#931: the server holds the note masked (#862), the tablet pushes it as typed. The same
    discount pushed again is not new, so its proof is not asked again: a manager whose PIN
    changed since (new proof key) does not make the order `identity_unverified`."""
    asked = with_text(given("5"), note="tarjeta 4111 1111 1111 1111")
    sent = proven(asked, subject, target)
    if subject == "line_discount":
        document = order([line(1).model_copy(update={"discount": sent})])
    else:
        document = order([line(1)], discount=sent)
    first = merge_order(None, document, CHECKED)
    assert first.document is not None and SyncFlag.identity_unverified not in first.result.flags
    assert "4111" not in (first.document.model_dump_json())
    new_key = {**PROOF_KEYS, MANAGER: b"\x07" * 32}
    later = replace(CHECKED, proof_keys=new_key)
    again = merge_order(first.document, document, later)
    assert SyncFlag.identity_unverified not in again.result.flags


def test_a_repeated_line_id_cannot_borrow_another_copys_discount_for_its_proof() -> None:
    """#931 (security review): the proof of a 5 % discount on one copy of a line does not
    stand for a courtesy on another copy with the same id: each copy is checked as it is."""
    five = proven(given("5"), "line_discount", LINE_ID)
    free = given(kind="courtesy").model_copy(
        update={"authorization_proof": five.authorization_proof}
    )
    first, second = line(1), line(1)
    doc = order(
        [first.model_copy(update={"discount": free}), second.model_copy(update={"discount": five})]
    )
    acts = new_acts_of_order(None, doc, typed=doc)
    assert not all_proven(
        acts,
        device_id=DEVICE0,
        sessions=CHECKED.pin_sessions,
        proof_keys=PROOF_KEYS,
        session_max=CHECKED.pin_session_max,
    )


def test_a_note_the_server_masks_still_checks_against_what_the_manager_signed() -> None:
    """A card number in a note is masked when stored (#862), but the proof is for the words the
    manager saw: the order is flagged `reference_redacted`, not `identity_unverified`."""
    asked = with_text(given("5"), note="tarjeta 4111 1111 1111 1111")
    found = flags("line_discount", proven(asked, "line_discount", LINE_ID))
    assert SyncFlag.identity_unverified not in found


# TM-2111 (proposed): the proof of a whole-bill percent signs its cap in pesos --------------------


def capped(cap: int | None) -> p.Discount:
    return p.Discount.model_validate({**given("50").model_dump(), "cap": cap})


def test_a_proof_for_a_capped_percent_goes_through_clean() -> None:
    assert flags("order_discount", proven(capped(4500), "order_discount", ORDER_ID)) == []


def test_a_proof_for_a_cap_of_45_pesos_does_not_allow_150() -> None:
    wider = proven(capped(15000), "order_discount", ORDER_ID, allowed=capped(4500))
    assert flags("order_discount", wider) == [SyncFlag.identity_unverified]


def test_a_proof_for_a_cap_does_not_allow_dropping_it() -> None:
    loose = proven(capped(None), "order_discount", ORDER_ID, allowed=capped(4500))
    assert flags("order_discount", loose) == [SyncFlag.identity_unverified]
