"""#175 (proposed, "recontar-pin"): the recount-PIN cases every implementation answers alike
(`packages/api-contracts/vectors/recount_pin.json`; the tablet's test reads the same file)."""

import json

from recount_pin_vectors import TARGET, document

from tamal_contracts.permissions import Role


def test_the_vectors_file_is_what_the_server_works_out() -> None:
    assert json.loads(TARGET.read_text()) == document(), (
        "stale: uv run python packages/pos-core/tests/recount_pin_vectors.py"
    )


def test_only_someone_else_who_may_reopen_allows_the_closers_recount() -> None:
    cases = document()["cases"]
    for case in cases:
        if not case["is_closer"]:
            assert case["needs_manager"] is False and case["approval"] == "not_needed"
            continue
        assert case["needs_manager"] is True
        approver = case["approver"]
        if approver is None:
            assert case["approval"] == "missing"
        elif approver["is_closer"]:
            # TM-2264: a closer who may reopen allows her own only when she is alone at the
            # location, which the server checks apart (`refuses_self_recount`) as it arrives
            reopens = case["role"] in {Role.owner, Role.admin, Role.manager}
            assert case["approval"] == ("self_approved" if reopens else "not_allowed"), case
        else:
            allowed = approver["role"] in {Role.owner, Role.admin, Role.manager}
            assert case["approval"] == ("approved" if allowed else "not_allowed"), case
    roles = {case["role"] for case in cases}
    assert roles == {role.value for role in Role}
