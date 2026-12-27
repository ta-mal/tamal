"""TM-175 (contract v0.145.0, proposed, recommended default "recontar-pin"), in the database.

The cashier closed the shift and saw what the drawer should hold. Her recount:
- with a manager's real PIN proof of that recount stands; the manager and the proof are stored
  with it and the first count stays as the kept close;
- with no PIN is stored, held (`sync_conflict`) and flagged `permission_missing`, never applied;
- with a manager's proof made for anything else (a cash movement, another reason) is stored,
  held and flagged `identity_unverified`.
A close that arrives carrying an approval reads back as it was sent (the kept close's columns).

Money in centavos: 100500 is $1,005.00.
"""

from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at, verifier_key
from test_shift_conflict_db import closed, opened, pushed, stored_shift

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import standing_count

pytestmark = pytest.mark.db

FIRST, AGAIN = 100500, 100000
REASON = "Faltó contar un billete"


@pytest.fixture
def staff(rig: Rig) -> tuple[UUID, UUID, UUID]:
    """One tablet where the cashier and a manager each typed their PIN."""
    tablet = rig.device()
    cashier, manager = rig.person("cashier"), rig.person("manager")
    rig.push(tablet, sessions=[rig.session(tablet, who, at(-40)) for who in (cashier, manager)])
    return tablet, cashier, manager


def _recount(shift: p.Shift, minutes: float, by: UUID) -> p.Shift:
    assert shift.close is not None
    close = shift.close.model_copy(
        update={
            "at": at(minutes),
            "by": by,
            "counted_cash": AGAIN,
            "difference": AGAIN - shift.close.expected_cash,
            "recount_reason": REASON,
        }
    )
    return shift.model_copy(update={"close": close, "updated_at": close.at})


def _allowed(rig: Rig, shift: p.Shift, manager: UUID, *, reason: str | None = None) -> p.Shift:
    """The recount allowed by `manager`'s PIN typed on its tablet, the proof signing `reason`
    (the recount's own when None)."""
    close = shift.close
    assert close is not None
    reason = close.recount_reason or "" if reason is None else reason
    key = pin.proof_key(verifier_key(rig.salts[shift.device_id]), rig.pin_keys[manager])
    message = pin.recount_authorization_message(
        manager, shift.device_id, shift.id, close.at,
        by=close.by, counted_cash=close.counted_cash, reason=reason,
    )  # fmt: skip
    signed = close.model_copy(
        update={"authorized_by": manager, "authorization_proof": pin.prove(key, message)}
    )
    return shift.model_copy(update={"close": signed})


def _closed(rig: Rig, tablet: UUID, cashier: UUID) -> p.Shift:
    shift = closed(opened(uuid4(), tablet, cashier, 100000, rig), 60, cashier, FIRST)
    assert pushed(rig, tablet, shift) == ("applied", [])
    return shift


def test_the_cashiers_recount_with_a_managers_pin_stands_and_keeps_the_first_count(
    rig: Rig, staff: tuple[UUID, UUID, UUID]
) -> None:
    tablet, cashier, manager = staff
    shift = _closed(rig, tablet, cashier)
    allowed = _allowed(rig, _recount(shift, 62, cashier), manager)
    assert pushed(rig, tablet, allowed) == ("merged", [])
    stored = stored_shift(rig, shift.id)
    assert standing_count(stored) == AGAIN
    assert stored.close == shift.close  # the first count, kept
    assert stored.recount is not None and stored.recount.close is not None
    assert stored.recount.close.authorized_by == manager
    assert stored.recount.close.authorization_proof == allowed.close.authorization_proof  # type: ignore[union-attr]
    # sent again, nothing changes
    assert pushed(rig, tablet, allowed) == ("unchanged", [])


def test_the_cashiers_recount_without_a_pin_is_stored_held_and_not_applied(
    rig: Rig, staff: tuple[UUID, UUID, UUID]
) -> None:
    tablet, cashier, _ = staff
    shift = _closed(rig, tablet, cashier)
    outcome, flags = pushed(rig, tablet, _recount(shift, 62, cashier))
    assert outcome == "merged"
    assert set(flags) == {SyncFlag.permission_missing, SyncFlag.sync_conflict}
    stored = stored_shift(rig, shift.id)
    assert standing_count(stored) == FIRST
    assert AGAIN in [r.close.counted_cash for r in stored.received if r.close]


def test_a_pin_given_for_another_thing_does_not_stand_behind_the_recount(
    rig: Rig, staff: tuple[UUID, UUID, UUID]
) -> None:
    tablet, cashier, manager = staff
    shift = _closed(rig, tablet, cashier)
    other_reason = _allowed(rig, _recount(shift, 62, cashier), manager, reason="Otra razón")
    outcome, flags = pushed(rig, tablet, other_reason)
    assert outcome == "merged"
    assert {SyncFlag.identity_unverified, SyncFlag.sync_conflict} <= set(flags)
    assert standing_count(stored_shift(rig, shift.id)) == FIRST

    # a proof the manager made for a cash movement, pasted on another shift's recount
    second = _closed(rig, tablet, cashier)
    recount = _recount(second, 62, cashier)
    assert recount.close is not None
    key = pin.proof_key(verifier_key(rig.salts[tablet]), rig.pin_keys[manager])
    moved = pin.cash_movement_authorization_message(
        manager, tablet, second.id, recount.close.at, "cash_out", AGAIN,
        shift_id=second.id, created_by=cashier, reason_code="supplies",
    )  # fmt: skip
    pasted = recount.close.model_copy(
        update={"authorized_by": manager, "authorization_proof": pin.prove(key, moved)}
    )
    outcome, flags = pushed(rig, tablet, recount.model_copy(update={"close": pasted}))
    assert SyncFlag.identity_unverified in flags
    assert standing_count(stored_shift(rig, second.id)) == FIRST


def test_a_close_that_arrives_with_an_approval_reads_back_as_sent(
    rig: Rig, staff: tuple[UUID, UUID, UUID]
) -> None:
    tablet, cashier, manager = staff
    shift = closed(opened(uuid4(), tablet, cashier, 100000, rig), 60, cashier, FIRST)
    first = _allowed(rig, _recount(shift, 60, cashier), manager)  # a recount sent as the first
    pushed(rig, tablet, first)
    stored = stored_shift(rig, shift.id)
    assert stored.close == first.close
