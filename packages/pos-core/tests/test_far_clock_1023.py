"""#1023 (from #1016): a far-off device clock never costs a sale its manager's approval. A proof
signs the instant the device wrote, so it is checked against the document as sent, not as held at
the calendar's edge; and a far-off PIN session that was proven when it was stored stands behind
the work of a later push too."""

import datetime as dt
from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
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
from test_flags_shifts_and_push import CHECKED, push, push_with

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import StoredDocuments, merge_push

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
        authorization_proof=_signed(MANAGER, "cash_movement", uid(5, 1), at),
    )

    merged = merge_push(
        push(movement, device_id=DEVICE0, pin_sessions=[session]),
        StoredDocuments(shifts={held.id: held}),
        CHECKED,
    )

    assert SyncFlag.clock_skew in merged.results[1].flags
    assert SyncFlag.identity_unverified not in merged.results[1].flags


@pytest.mark.parametrize("at", FAR)
def test_a_later_push_stands_on_a_far_off_session_stored_proven(at: dt.datetime) -> None:
    first = merge_push(push_with([_far_session(at)], _far_order(at)), StoredDocuments(), CHECKED)
    stored = {s.id: s for s in first.pin_sessions}
    other = _far_order(at).model_copy(update={"id": uid(9, 2), "folio": "A-0002"})

    later = merge_push(push_with([], other), StoredDocuments(pin_sessions=stored), CHECKED)

    assert SyncFlag.identity_unverified not in later.results[0].flags


def test_a_far_off_session_stored_unverified_stands_behind_nothing_later() -> None:
    wrong = _far_session(YEAR_2200).model_copy(update={"proof": "A" * 42 + "A="})
    first = merge_push(push_with([wrong], _far_order(YEAR_2200)), StoredDocuments(), CHECKED)
    stored = {s.id: s for s in first.pin_sessions}
    other = _far_order(YEAR_2200).model_copy(update={"id": uid(9, 2), "folio": "A-0002"})

    later = merge_push(push_with([], other), StoredDocuments(pin_sessions=stored), CHECKED)

    assert SyncFlag.identity_unverified in later.results[0].flags


def test_a_session_that_is_only_near_the_edge_is_proved_again() -> None:
    """Only a session held at an edge was proven against a time the server no longer has."""
    near = dt.datetime(2199, 12, 31, 23, 0, tzinfo=dt.UTC)
    good = _far_session(near)
    stored = good.model_copy(update={"proof": "A" * 42 + "A="})
    mine = _far_order(near).model_copy(update={"id": uid(9, 2)})

    later = merge_push(
        push_with([], mine), StoredDocuments(pin_sessions={stored.id: stored}), CHECKED
    )

    assert SyncFlag.identity_unverified in later.results[0].flags
    assert replace(CTX).device_id == DEVICE0
