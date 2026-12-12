"""TM-150: the real API (`apps/api`) matches the contract file (`tamal.v1.json`), operation by
operation, from the two OpenAPI documents (no database). The answers themselves, over a real
database, are checked in tests/pos/test_conformance_db.py.

For each operation both documents name: the status codes the real route declares are all in the
contract (the refusals every route can give, 401, 403, 426, 429, are declared by the contract only
and the walk in the database test checks a few of them), the security and `x-permission` are the
same, and the parameters, the request body and the success body accept the same things.
An operation only the contract names must be in `NOT_BUILT`, and one only the real API names in
`NOT_IN_CONTRACT`, so the lists fail when they drift: building a route, or adding one, is a change
to this file in the same PR.
"""

from typing import Any

import pytest
from contract_rig import Op, contract, operations, request_schema, shape

from mermia_api.main import app

CONTRACT = contract()
REAL = operations(app.openapi())
WANTED = operations(CONTRACT)

NOT_IN_CONTRACT: set[Op] = {
    ("GET", "/health"),  # the host's own probe (Render), outside `/v1`
}

NOT_BUILT: set[Op] = {
    ("DELETE", "/v1/finance/expense-categories/{id}"),
    ("DELETE", "/v1/finance/expenses/{id}"),
    ("DELETE", "/v1/finance/payroll/{id}"),
    ("DELETE", "/v1/finance/recurring-expenses/{id}"),
    ("DELETE", "/v1/ingredients/{id}"),
    ("DELETE", "/v1/staff/{id}"),
    ("DELETE", "/v1/storage-areas/{id}"),
    ("DELETE", "/v1/suppliers/{id}"),
    ("GET", "/v1/alerts"),
    ("GET", "/v1/costing/dishes"),
    ("GET", "/v1/costing/dishes/{menu_item_id}"),
    ("GET", "/v1/files/{id}"),
    ("GET", "/v1/finance/expense-categories"),
    ("GET", "/v1/finance/expense-categories/{id}"),
    ("GET", "/v1/finance/expenses"),
    ("GET", "/v1/finance/expenses/{id}"),
    ("GET", "/v1/finance/income-statement"),
    ("GET", "/v1/finance/payroll"),
    ("GET", "/v1/finance/payroll/{id}"),
    ("GET", "/v1/finance/recurring-expenses"),
    ("GET", "/v1/finance/recurring-expenses/{id}"),
    ("GET", "/v1/ingredients"),
    ("GET", "/v1/ingredients/{id}"),
    ("GET", "/v1/ingredients/{id}/price-history"),
    ("GET", "/v1/inventory/counts"),
    ("GET", "/v1/inventory/counts/{id}"),
    ("GET", "/v1/inventory/counts/{id}/variance"),
    ("GET", "/v1/inventory/movements"),
    ("GET", "/v1/inventory/production"),
    ("GET", "/v1/inventory/stock"),
    ("GET", "/v1/inventory/waste"),
    ("GET", "/v1/purchases"),
    ("GET", "/v1/purchases/{id}"),
    ("GET", "/v1/purchasing/capture-usage"),
    ("GET", "/v1/purchasing/reorder-suggestions"),
    ("GET", "/v1/recipes"),
    ("GET", "/v1/recipes/{id}"),
    ("GET", "/v1/reports/dashboard"),
    ("GET", "/v1/reports/sales"),
    ("GET", "/v1/settings"),
    ("GET", "/v1/staff"),
    ("GET", "/v1/staff/{id}"),
    ("GET", "/v1/storage-areas"),
    ("GET", "/v1/storage-areas/{id}"),
    ("GET", "/v1/suppliers"),
    ("GET", "/v1/suppliers/{id}"),
    ("PATCH", "/v1/finance/expense-categories/{id}"),
    ("PATCH", "/v1/finance/expenses/{id}"),
    ("PATCH", "/v1/finance/payroll/{id}"),
    ("PATCH", "/v1/finance/recurring-expenses/{id}"),
    ("PATCH", "/v1/ingredients/{id}"),
    ("PATCH", "/v1/purchases/{id}"),
    ("PATCH", "/v1/settings"),
    ("PATCH", "/v1/staff/{id}"),
    ("PATCH", "/v1/storage-areas/{id}"),
    ("PATCH", "/v1/suppliers/{id}"),
    ("POST", "/v1/alerts/{id}/ack"),
    ("POST", "/v1/files"),
    ("POST", "/v1/finance/expense-categories"),
    ("POST", "/v1/finance/expenses"),
    ("POST", "/v1/finance/payroll"),
    ("POST", "/v1/finance/recurring-expenses"),
    ("POST", "/v1/ingredients"),
    ("POST", "/v1/inventory/adjustments"),
    ("POST", "/v1/inventory/counts"),
    ("POST", "/v1/inventory/counts/{id}/close"),
    ("POST", "/v1/inventory/production"),
    ("POST", "/v1/inventory/waste"),
    ("POST", "/v1/pos/sessions"),
    ("POST", "/v1/purchases"),
    ("POST", "/v1/purchases/import/cfdi"),
    ("POST", "/v1/purchases/import/photo"),
    ("POST", "/v1/purchases/{id}/confirm"),
    ("POST", "/v1/purchases/{id}/reverse"),
    ("POST", "/v1/recipes"),
    ("POST", "/v1/staff"),
    ("POST", "/v1/storage-areas"),
    ("POST", "/v1/suppliers"),
    ("PUT", "/v1/inventory/counts/{id}/lines"),
    ("PUT", "/v1/staff/{id}/pin"),
}

BUILT = sorted(set(REAL) & set(WANTED))
SUCCESS = ("200", "201", "204")


def _ids(op: Op) -> str:
    return f"{op[0]} {op[1]}"


def test_the_contract_routes_not_built_are_exactly_the_list() -> None:
    """The list a contract route leaves when it is built (it must come off) or when a route is
    added to the contract without being built (it must go on)."""
    missing = set(WANTED) - set(REAL)
    assert missing - NOT_BUILT == set(), "in the contract, not built, not listed in NOT_BUILT"
    assert NOT_BUILT - missing == set(), "listed in NOT_BUILT but built (or gone): take it off"


def test_the_real_routes_not_in_the_contract_are_exactly_the_list() -> None:
    extra = set(REAL) - set(WANTED)
    assert extra - NOT_IN_CONTRACT == set(), "a real route the contract does not name"
    assert NOT_IN_CONTRACT - extra == set(), "listed in NOT_IN_CONTRACT but gone or in the contract"


def test_the_not_built_list(capsys: pytest.CaptureFixture[str]) -> None:
    """Prints what is left to build (`pytest -rP`, or `-s`)."""
    with capsys.disabled():
        print(f"\ncontract routes not built yet ({len(NOT_BUILT)}):")
        for method, path in sorted(NOT_BUILT, key=lambda o: (o[1], o[0])):
            print(f"  {method} {path}")


@pytest.mark.parametrize("op", BUILT, ids=_ids)
def test_a_real_route_answers_only_statuses_the_contract_lists(op: Op) -> None:
    said = set(REAL[op]["responses"]) - set(WANTED[op]["responses"])
    assert said == set(), f"the route can answer {sorted(said)}, which the contract does not list"


@pytest.mark.parametrize("op", BUILT, ids=_ids)
def test_a_real_route_has_the_contracts_success_status(op: Op) -> None:
    ours = {c for c in REAL[op]["responses"] if c in SUCCESS}
    theirs = {c for c in WANTED[op]["responses"] if c in SUCCESS}
    assert ours == theirs


@pytest.mark.parametrize("op", BUILT, ids=_ids)
def test_a_real_route_has_the_contracts_security_and_permission(op: Op) -> None:
    for key in ("security", "x-permission"):
        assert REAL[op].get(key) == WANTED[op].get(key), key


def _params(doc: dict[str, Any], op: dict[str, Any]) -> dict[tuple[str, str], Any]:
    return {
        # header names are case-blind (HTTP), so FastAPI's `idempotency-key` is the alias's
        (p["in"], p["name"].lower()): (p.get("required", False), shape(doc, p.get("schema", {})))
        for p in op.get("parameters", [])
    }


@pytest.mark.parametrize("op", BUILT, ids=_ids)
def test_a_real_route_takes_the_contracts_parameters(op: Op) -> None:
    assert _params(app.openapi(), REAL[op]) == _params(CONTRACT, WANTED[op])


@pytest.mark.parametrize("op", BUILT, ids=_ids)
def test_a_real_route_takes_the_contracts_request_body(op: Op) -> None:
    ours, theirs = request_schema(REAL[op]), request_schema(WANTED[op])
    assert (ours is None) == (theirs is None)
    if ours is not None and theirs is not None:
        assert shape(app.openapi(), ours) == shape(CONTRACT, theirs)


@pytest.mark.parametrize("op", BUILT, ids=_ids)
def test_a_real_route_answers_the_contracts_success_body(op: Op) -> None:
    code = next(c for c in SUCCESS if c in WANTED[op]["responses"])
    ours = REAL[op]["responses"][code].get("content", {}).get("application/json", {})
    theirs = WANTED[op]["responses"][code].get("content", {}).get("application/json", {})
    assert shape(app.openapi(), ours.get("schema")) == shape(CONTRACT, theirs.get("schema"))
