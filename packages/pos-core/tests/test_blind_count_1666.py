"""#1666 (proposed, recommended default "conteo-ciego"; design 08 section 6.2): the blind count.

While a shift is open, only someone who may reopen (`pos.reopen`: an owner, an admin or a manager)
may see what its drawer should hold; once it is counted, anyone who may read it does. The server
answers by this rule and the tablet shows by it: the cases are the contract's
(`packages/api-contracts/vectors/blind_count.json`), which the tablet's test reads too."""

import json
from pathlib import Path

from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role, pin_session_permissions
from tamal_pos_core.blind_count import may_see_drawer_cash

VECTORS = Path(__file__).parents[3] / "packages/api-contracts/vectors/blind_count.json"


def _cases() -> list[dict[str, object]]:
    cases: list[dict[str, object]] = json.loads(VECTORS.read_text())["cases"]
    return cases


def test_the_vectors_hold_every_role_open_and_counted_with_its_pin_permissions() -> None:
    cases = _cases()
    seen = {(c["role"], c["counted"]) for c in cases}
    assert seen == {(r.value, counted) for r in Role for counted in (False, True)}
    for case in cases:
        role = Role(str(case["role"]))
        assert case["permissions"] == [p.value for p in pin_session_permissions(role)], role


def test_the_rule_answers_every_case_as_the_vectors_say() -> None:
    for case in _cases():
        held = case["permissions"]
        assert isinstance(held, list)
        permissions = [Permission(str(p)) for p in held]
        got = may_see_drawer_cash(permissions, counted=bool(case["counted"]))
        assert got is case["sees"], case


def test_a_cashier_never_sees_an_open_drawer_and_a_manager_does() -> None:
    assert not may_see_drawer_cash(ROLE_PERMISSIONS[Role.cashier], counted=False)
    assert may_see_drawer_cash(ROLE_PERMISSIONS[Role.manager], counted=False)
    # her own account does not open it either: the rule is the permission, not the session
    assert not may_see_drawer_cash(ROLE_PERMISSIONS[Role.support], counted=False)
    # nobody named (a device's own token) sees an open drawer; a counted one is no secret
    assert not may_see_drawer_cash([], counted=False)
    assert may_see_drawer_cash([], counted=True)


def test_the_holders_are_exactly_those_who_may_reopen() -> None:
    sees = {r for r in Role if may_see_drawer_cash(ROLE_PERMISSIONS[r], counted=False)}
    assert sees == {r for r in Role if Permission.pos_reopen in ROLE_PERMISSIONS[r]}
    assert sees == {Role.owner, Role.admin, Role.manager}
