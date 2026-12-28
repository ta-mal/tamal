"""#1837 (proposed, recommended default "ultima-llamada"): the kitchen request and its proof.

A manager's proof signs the location, the state, a last call's minutes and `changed_at`, so a
proof of a last call never passes for a close, a reopening or another number of minutes. The
worked cases are the contract's (`vectors/kitchen_state.json` `proofs`), which the tablet's
`pinCrypto` passes too.
"""

import datetime as dt
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import pin
from tamal_contracts.kitchen import (
    LAST_CALL_DEFAULT_MINUTES,
    KitchenState,
    KitchenStateRequest,
)
from tamal_contracts.sync import PosSnapshot, PullChanges

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[1] / "vectors/kitchen_state.json").read_text()
)
PROOFS = VECTORS["proofs"]
AT = dt.datetime(2026, 12, 27, 4, 30, tzinfo=dt.UTC)
SESSION = {
    "id": str(UUID(int=4)),
    "staff_id": str(UUID(int=13)),
    "device_id": str(UUID(int=20)),
    "started_at": AT.isoformat(),
    "proof": "A" * 43 + "=",
}


@pytest.mark.parametrize("case", PROOFS["cases"], ids=lambda c: f"{c['state']}-{c['minutes']}")
def test_the_kitchen_proof_signs_state_minutes_location_and_clock(case: dict[str, Any]) -> None:
    message = pin.kitchen_authorization_message(
        UUID(PROOFS["staff_id"]),
        UUID(PROOFS["device_id"]),
        UUID(PROOFS["location_id"]),
        dt.datetime.fromisoformat(PROOFS["at"]),
        state=case["state"],
        minutes=case["minutes"],
    )
    assert message.decode("ascii") == case["message"]
    assert pin.prove(pin.unb64(PROOFS["proof_key"]), message) == case["proof"]


def test_a_proof_of_one_change_never_passes_for_another() -> None:
    proofs = {case["proof"] for case in PROOFS["cases"]}
    assert len(proofs) == len(PROOFS["cases"])


def test_the_generic_message_refuses_the_kitchen_subject() -> None:
    with pytest.raises(ValueError):
        pin.authorization_message(UUID(int=1), UUID(int=2), "kitchen_state", UUID(int=3), AT)


ALLOWANCES = VECTORS["allowance_proofs"]


@pytest.mark.parametrize("case", ALLOWANCES["cases"], ids=lambda c: f"cycle-{c['cycle']}")
def test_the_allowance_proof_signs_its_dishes_order_and_cycle(case: dict[str, Any]) -> None:
    message = pin.kitchen_allowed_authorization_message(
        UUID(PROOFS["staff_id"]),
        UUID(PROOFS["device_id"]),
        UUID(ALLOWANCES["event_id"]),
        dt.datetime.fromisoformat(PROOFS["at"]),
        order_id=UUID(ALLOWANCES["order_id"]),
        cycle=case["cycle"],
        line_ids=[UUID(x) for x in case["line_ids"]],
    )
    assert message.decode("ascii") == case["message"]
    assert pin.prove(pin.unb64(PROOFS["proof_key"]), message) == case["proof"]


@pytest.mark.parametrize(("state", "minutes"), [("closed", 15), ("open", 15), ("last_call", None)])
def test_minutes_go_with_a_last_call_only(state: str, minutes: int | None) -> None:
    with pytest.raises(ValueError):
        pin.kitchen_authorization_message(
            UUID(int=1), UUID(int=2), UUID(int=3), AT, state=state, minutes=minutes
        )


def test_a_last_call_lasts_15_minutes_by_default() -> None:
    body = KitchenStateRequest.model_validate(
        {"state": "last_call", "changed_at": AT.isoformat(), "pin_session": SESSION}
    )
    assert body.last_call_minutes() == LAST_CALL_DEFAULT_MINUTES == 15
    close = body.model_copy(update={"state": KitchenState.closed})
    assert close.last_call_minutes() is None


@pytest.mark.parametrize(
    "extra",
    [
        {"state": "closed", "minutes": 10, "pin_session": SESSION},
        {"state": "last_call", "minutes": 0, "pin_session": SESSION},
        {"state": "last_call", "minutes": 121, "pin_session": SESSION},
        {"state": "closed"},
        {"state": "closed", "pin_session": SESSION, "authorized_by": str(UUID(int=13))},
        {"state": "closed", "authorized_by": str(UUID(int=13))},
    ],
)
def test_a_request_is_one_way_and_its_minutes_in_range(extra: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        KitchenStateRequest.model_validate({"changed_at": AT.isoformat(), **extra})


def test_the_snapshot_and_every_pull_carry_the_kitchen() -> None:
    assert "kitchen" in PosSnapshot.model_fields
    assert "kitchen" in PullChanges.model_fields
    assert PullChanges().kitchen is None
