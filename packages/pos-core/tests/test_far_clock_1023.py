"""#1023 (from #1016): a far-off device clock never costs a sale its manager's approval. A proof
signs the instant the device wrote, so it is checked against the document as sent, not as held at
the calendar's edge. Work behind a far-off session stored by an earlier push is held, never
refused."""

import datetime as dt
from dataclasses import replace
from decimal import Decimal
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    DEVICE0,
    MANAGER,
    PROOF_KEYS,
    WAITER,
    line,
    order,
    shift,
    uid,
)
from test_far_clock_1016 import YEAR_1, YEAR_2200, _far_order, _far_session
from test_flags_price import FISH, PRICES
from test_flags_shifts_and_push import CHECKED, push, push_with

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import StoredDocuments, merge_push
from tamal_pos_core.identity import Act, signed_times

FAR = [YEAR_1, YEAR_2200]


def _signed(who: UUID, subject: str, subject_id: UUID, when: dt.datetime) -> str:
    message = pin.authorization_message(who, DEVICE0, subject, subject_id, when)
    return pin.prove(PROOF_KEYS[who], message)


def _far_void_order(at: dt.datetime, proof_at: dt.datetime) -> p.Order:
    """A waiter's void, allowed by the manager, written on a clock that read `at`."""
    mine = line(1)
    voided = mine.model_copy(
        update={
            "created_at": at,
            "void": p.LineVoid(
                at=at,
                by=WAITER,
                authorized_by=MANAGER,
                authorization_proof=_signed(MANAGER, "void", mine.id, proof_at),
                reason_code="wrong_item",
                was_prepared=False,
            ),
        }
    )
    return order([voided], opened_at=at, updated_at=at)


@pytest.mark.parametrize("at", FAR)
def test_the_manager_proof_of_a_far_off_void_is_checked_as_sent(at: dt.datetime) -> None:
    session = _far_session(at)

    merged = merge_push(push_with([session], _far_void_order(at, at)), StoredDocuments(), CHECKED)

    assert SyncFlag.clock_skew in merged.results[1].flags
    assert SyncFlag.identity_unverified not in merged.results[1].flags


def test_a_far_off_void_whose_proof_is_of_another_time_is_still_unverified() -> None:
    session = _far_session(YEAR_2200)

    merged = merge_push(
        push_with([session], _far_void_order(YEAR_2200, YEAR_1)), StoredDocuments(), CHECKED
    )

    assert SyncFlag.identity_unverified in merged.results[1].flags


@pytest.mark.parametrize("at", FAR)
def test_the_manager_proof_of_a_far_off_cash_movement_is_checked_as_sent(
    at: dt.datetime,
) -> None:
    session = _far_session(at).model_copy(update={"staff_id": CASHIER})
    message = pin.session_message(session.id, CASHIER, DEVICE0, at)
    session = session.model_copy(update={"proof": pin.prove(PROOF_KEYS[CASHIER], message)})
    held = shift()
    movement = p.CashMovement(
        id=uid(5, 1),
        shift_id=held.id,
        kind=p.CashMovementKind.cash_out,
        amount=5000,
        reason_code="supplies",
        created_at=at,
        created_by=CASHIER,
        device_id=UUID(int=20),
        authorized_by=MANAGER,
        authorization_proof=pin.prove(
            PROOF_KEYS[MANAGER],
            pin.cash_movement_authorization_message(
                MANAGER,
                DEVICE0,
                uid(5, 1),
                at,
                "cash_out",
                5000,
                shift_id=held.id,
                created_by=CASHIER,
                reason_code="supplies",
            ),
        ),
    )

    merged = merge_push(
        push(movement, device_id=DEVICE0, pin_sessions=[session]),
        StoredDocuments(shifts={held.id: held}),
        CHECKED,
    )

    assert SyncFlag.clock_skew in merged.results[1].flags
    assert SyncFlag.identity_unverified not in merged.results[1].flags


@pytest.mark.parametrize("at", FAR)
def test_the_manager_proof_of_a_far_off_open_price_is_checked_as_sent(at: dt.datetime) -> None:
    ctx = replace(
        CHECKED, menu_item_ids=[FISH], menu_prices=replace(PRICES, min_price={FISH: 15000})
    )
    base = line(1, 10000, item=1).model_copy(update={"created_at": at})
    message = pin.price_authorization_message(MANAGER, DEVICE0, base.id, at, 10000)
    approval = p.LinePriceApproval(
        at=at,
        authorized_by=MANAGER,
        authorization_proof=pin.prove(PROOF_KEYS[MANAGER], message),
    )
    mine = order(
        [base.model_copy(update={"price_approval": approval})], opened_at=at, updated_at=at
    )

    merged = merge_push(push_with([_far_session(at)], mine), StoredDocuments(), ctx)

    flags = merged.results[1].flags
    assert SyncFlag.price_changed not in flags
    assert SyncFlag.identity_unverified not in flags
    [held] = merged.orders
    assert held.lines[0].price_approval is not None
    assert held.lines[0].price_approval.server_verified


def _far_discount_order(at: dt.datetime, proof_at: dt.datetime) -> p.Order:
    """TM-2184: the waiter's 20 % off a dish, allowed by the manager, on a clock that read `at`."""
    mine = line(1).model_copy(update={"created_at": at})
    given = p.Discount(
        kind=p.DiscountKind.percent,
        percent=Decimal("20"),
        reason_code="promo",
        at=at,
        by=WAITER,
        authorized_by=MANAGER,
    )
    message = pin.discount_authorization_message(
        MANAGER, DEVICE0, "line_discount", mine.id, proof_at, "percent",
        percent=Decimal("20"), amount=None, qty=None, reason_code="promo", note=None,
    )  # fmt: skip
    given = given.model_copy(
        update={"authorization_proof": pin.prove(PROOF_KEYS[MANAGER], message)}
    )
    clocks = mine.changed_at.model_copy(update={"discount": at})
    return order(
        [mine.model_copy(update={"discount": given, "changed_at": clocks})],
        opened_at=at,
        updated_at=at,
    )


@pytest.mark.parametrize("at", FAR)
def test_the_manager_proof_of_a_far_off_line_discount_is_checked_as_sent(at: dt.datetime) -> None:
    mine = _far_discount_order(at, at)

    merged = merge_push(push_with([_far_session(at)], mine), StoredDocuments(), CHECKED)

    assert SyncFlag.clock_skew in merged.results[1].flags
    assert SyncFlag.identity_unverified not in merged.results[1].flags


def test_a_far_off_line_discount_whose_proof_is_of_another_time_is_still_unverified() -> None:
    mine = _far_discount_order(YEAR_2200, YEAR_1)

    merged = merge_push(push_with([_far_session(YEAR_2200)], mine), StoredDocuments(), CHECKED)

    assert SyncFlag.identity_unverified in merged.results[1].flags


@pytest.mark.parametrize("at", FAR)
def test_work_behind_a_far_off_session_stored_by_an_earlier_push_is_held_not_refused(
    at: dt.datetime,
) -> None:
    """The proof of that session signed a time the server does not keep, and trusting it again
    would outlive a new pairing or a changed PIN (contract 5.8): the sale is stored, flagged
    `identity_unverified`, and a manager clears the hold."""
    first = merge_push(push_with([_far_session(at)], _far_order(at)), StoredDocuments(), CHECKED)
    stored = {s.id: s for s in first.pin_sessions}
    other = _far_order(at).model_copy(update={"id": uid(9, 2), "folio": "A-0002"})

    later = merge_push(push_with([], other), StoredDocuments(pin_sessions=stored), CHECKED)

    assert later.results[0].outcome is PushOutcome.applied
    assert SyncFlag.identity_unverified in later.results[0].flags


def test_a_thing_named_twice_has_no_signed_time() -> None:
    """A device repeating an id must not move one proof to another act."""
    once = Act(WAITER, YEAR_2200, MANAGER, "p", "void", uid(2, 1))
    again = Act(WAITER, YEAR_1, MANAGER, "q", "void", uid(2, 1))
    other = Act(WAITER, YEAR_1, MANAGER, "r", "void", uid(2, 2))

    assert signed_times([once, again, other]) == {("void", uid(2, 2)): YEAR_1}
