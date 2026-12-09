"""#343: an RPC's meta says how many POS sales are held for review on the days it answers for, and
for how much (`Meta.held_sales`), so the agent can say "hay N ventas por $X en revisión" instead
of quoting totals that leave them out without saying so."""

import copy
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import TypeAdapter, ValidationError

from mermia_contracts.rpc import RPCS, RpcEnvelope

EXAMPLES = Path(__file__).parent / "examples" / "rpc"
HELD = {
    "count": 3,
    "amount": {"raw": 123450, "text": "$1,234.50"},
    "counted": {"raw": 50000, "text": "$500.00"},
}


def _summary() -> tuple[TypeAdapter[Any], dict[str, Any]]:
    doc = json.loads((EXAMPLES / "get_sales_summary.json").read_text())
    adapter: TypeAdapter[Any] = TypeAdapter(RpcEnvelope[RPCS["get_sales_summary"].data])  # type: ignore[misc,arg-type]
    response: dict[str, Any] = doc["response"]
    return adapter, response


def test_meta_carries_the_held_sales() -> None:
    adapter, envelope = _summary()
    envelope["meta"]["held_sales"] = HELD
    parsed = adapter.validate_python(envelope)
    assert parsed.meta.held_sales.count == 3
    assert parsed.meta.held_sales.amount.raw == 123450
    assert parsed.meta.held_sales.counted.raw == 50000
    assert adapter.validate_json(adapter.dump_json(parsed, by_alias=True)) == parsed


def test_no_held_sales_is_no_key_or_null() -> None:
    adapter, envelope = _summary()
    assert adapter.validate_python(envelope).meta.held_sales is None
    envelope["meta"]["held_sales"] = None
    assert adapter.validate_python(envelope).meta.held_sales is None


def test_an_error_answer_may_carry_them_too() -> None:
    doc = json.loads((EXAMPLES / "get_sales_summary.error.json").read_text())
    envelope = doc["response"]
    envelope["meta"]["held_sales"] = HELD
    adapter: TypeAdapter[Any] = TypeAdapter(RpcEnvelope[RPCS["get_sales_summary"].data])  # type: ignore[misc,arg-type]
    assert adapter.validate_python(envelope).meta.held_sales.count == 3


@pytest.mark.parametrize(
    "bad",
    [
        {**HELD, "count": 0},  # none held is no held_sales, never a zero
        {**HELD, "count": "3"},
        {**HELD, "amount": {"raw": 1.5, "text": "$0.02"}},  # centavos are whole
        {**HELD, "amount": {"raw": -100, "text": "-$1.00"}},  # an order total is never negative
        {"count": 3, "counted": HELD["counted"]},
        {"count": 3, "amount": HELD["amount"]},  # without what the figures already count
    ],
)
def test_malformed_held_sales_are_refused(bad: dict[str, Any]) -> None:
    adapter, envelope = _summary()
    envelope = copy.deepcopy(envelope)
    envelope["meta"]["held_sales"] = bad
    with pytest.raises(ValidationError):
        adapter.validate_python(envelope)
