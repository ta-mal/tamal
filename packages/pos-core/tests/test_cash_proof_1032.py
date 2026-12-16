"""#1032 (from #1030): a manager's proof for a cash movement signs which shift it is in, what it
corrects, why, its note and its expense category too, so an approved correction cannot be pointed
at another movement or shift; and a movement written by another device than the one pushing it is
stored and held, never refused."""

from dataclasses import replace
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CASHIER, CTX, MANAGER, WAITER, authorization, cash, pin_session, uid
from test_flags_shifts_and_push import CHECKED

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_cash_movement

CTX_WITH_SESSION = replace(CHECKED, pin_sessions=[pin_session(1, CASHIER, t=0)])
OTHER_DEVICE = UUID(int=21)


def _flags(sent: p.CashMovement, ctx: Any = CTX_WITH_SESSION) -> list[SyncFlag]:
    merged = merge_cash_movement(None, sent, ctx)
    assert merged.document is not None  # stored, never refused
    return merged.result.flags


def _approved(**fields: Any) -> tuple[p.CashMovement, str]:
    base: dict[str, Any] = {"authorized_by": MANAGER, "t": 9}
    movement = cash(1, **(base | fields))
    return movement, authorization(MANAGER, "cash_movement", movement.id, t=9, movement=movement)


def test_a_movement_from_another_device_is_stored_and_held() -> None:
    assert _flags(cash(1, device_id=OTHER_DEVICE), CTX) == [SyncFlag.identity_unverified]
    assert _flags(cash(1), CTX) == []
    held = _flags(cash(1, device_id=OTHER_DEVICE))
    assert held == [SyncFlag.identity_unverified]


def test_a_manager_approved_correction_is_clean_and_signs_what_it_points_at() -> None:
    movement, proof = _approved(
        kind=p.CashMovementKind.correction, amount=-300, corrects_id=uid(5, 9)
    )
    signed = movement.model_copy(update={"authorization_proof": proof})
    assert _flags(signed) == []
    pointed_elsewhere = signed.model_copy(update={"corrects_id": uid(5, 8)})
    assert _flags(pointed_elsewhere) == [SyncFlag.identity_unverified]
    another_amount = signed.model_copy(update={"amount": 300})  # sign flipped
    assert _flags(another_amount) == [SyncFlag.identity_unverified]


def test_a_proof_allows_no_other_asker() -> None:
    """The movement cannot be moved onto another person who has a session on the tablet."""
    movement, proof = _approved()
    signed = movement.model_copy(update={"authorization_proof": proof})
    other = pin_session(2, WAITER, t=0)
    ctx = replace(CTX_WITH_SESSION, pin_sessions=[*CTX_WITH_SESSION.pin_sessions, other])
    assert _flags(signed, ctx) == []
    assert _flags(signed.model_copy(update={"created_by": WAITER}), ctx) == [
        SyncFlag.identity_unverified
    ]


@pytest.mark.parametrize(
    "change",
    [
        {"shift_id": uid(8, 2)},
        {"reason_code": "theft"},
        {"note": "otra cosa"},
        {"expense_category_id": uid(7, 1)},
    ],
)
def test_a_proof_allows_no_other_shift_reason_note_or_category(change: dict[str, Any]) -> None:
    movement, proof = _approved()
    signed = movement.model_copy(update={"authorization_proof": proof})
    assert _flags(signed) == []
    assert _flags(signed.model_copy(update=change)) == [SyncFlag.identity_unverified]
