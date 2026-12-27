"""#1669 (proposed, recommended default "retiro-contado"; keeps design 08 section 6.2's count).

A drop to the safe tells what the drawer should hold when its amount is "all but the float": a
cashier who may not see an open drawer is never offered that chip, and a drop someone else made
in her drawer shows her no amount until the shift is counted (her own drops she chose, so they
tell her nothing). The cases are the contract's (`packages/api-contracts/vectors/blind_drop.json`),
which the tablet's test reads too."""

import json
from pathlib import Path
from uuid import UUID

from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role, pin_session_permissions
from tamal_contracts.pos import CashMovement
from tamal_pos_core.blind_count import hidden_drop_amounts, may_see_drawer_cash, may_see_drop_amount

VECTORS = Path(__file__).parents[3] / "packages/api-contracts/vectors/blind_drop.json"


def _cases() -> list[dict[str, object]]:
    cases: list[dict[str, object]] = json.loads(VECTORS.read_text())["cases"]
    return cases


def test_the_vectors_hold_every_role_own_or_not_open_and_counted() -> None:
    cases = _cases()
    seen = {(c["role"], c["own"], c["counted"]) for c in cases}
    assert seen == {
        (r.value, own, counted) for r in Role for own in (False, True) for counted in (False, True)
    }
    assert len(cases) == len(seen)
    for case in cases:
        role = Role(str(case["role"]))
        assert case["permissions"] == [p.value for p in pin_session_permissions(role)], role


def test_the_rule_answers_every_case_as_the_vectors_say() -> None:
    for case in _cases():
        held = case["permissions"]
        assert isinstance(held, list)
        permissions = [Permission(str(p)) for p in held]
        got = may_see_drop_amount(permissions, counted=bool(case["counted"]), own=bool(case["own"]))
        assert got is case["sees"], case


def test_a_cashier_sees_her_own_drop_but_not_a_managers_until_counted() -> None:
    cashier = ROLE_PERMISSIONS[Role.cashier]
    assert may_see_drop_amount(cashier, counted=False, own=True)
    assert not may_see_drop_amount(cashier, counted=False, own=False)
    assert may_see_drop_amount(cashier, counted=True, own=False)
    # a manager sees every drop, as she sees the drawer
    assert may_see_drop_amount(ROLE_PERMISSIONS[Role.manager], counted=False, own=False)


def test_someone_elses_drop_is_hidden_exactly_from_who_may_not_see_the_drawer() -> None:
    for role in Role:
        held = ROLE_PERMISSIONS[role]
        assert may_see_drop_amount(held, counted=False, own=False) is may_see_drawer_cash(
            held, counted=False
        ), role


def _movement(fields: dict[str, object]) -> CashMovement:
    """A movement of the vectors, with the fields the rule does not read filled in."""
    return CashMovement.model_validate(
        {
            "shift_id": "00000000-0000-4000-8000-000000000701",
            "amount": 75000,
            "created_at": "2026-12-26T18:00:00Z",
            "device_id": "00000000-0000-4000-8000-000000000900",
            **fields,
        }
    )


def test_the_hidden_ids_of_each_ledger_are_the_vectors() -> None:
    ledgers: list[dict[str, object]] = json.loads(VECTORS.read_text())["ledgers"]
    assert len(ledgers) == 3
    for ledger in ledgers:
        raw = ledger["movements"]
        held = ledger["permissions"]
        want = ledger["hidden"]
        assert isinstance(raw, list) and isinstance(held, list) and isinstance(want, list)
        viewer = None if ledger["viewer"] is None else UUID(str(ledger["viewer"]))
        got = hidden_drop_amounts([_movement(m) for m in raw], viewer, [str(p) for p in held])
        assert sorted(str(i) for i in got) == sorted(str(i) for i in want), ledger["name"]
