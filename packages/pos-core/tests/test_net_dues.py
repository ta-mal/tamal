"""#1058: `net_dues` gives what the tablet's `netDues` gives, on the shared vectors."""

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from tamal_contracts import pos as p
from tamal_pos_core.credit import net_dues

VECTORS = Path(__file__).parents[2] / "api-contracts" / "vectors" / "net_dues.json"
CASES = json.loads(VECTORS.read_text())["cases"]
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_credit_goes_to_the_checks_that_still_owe(case: dict[str, Any]) -> None:
    checks = [
        p.Check(
            id=uuid4(),
            seq=c["seq"],
            status=p.CheckStatus.open,
            in_split=c["in_split"],
            totals=ZERO.model_copy(update={"due": c["due"]}),
        )
        for c in case["checks"]
    ]
    net = net_dues(checks)
    assert [net[c.id] for c in checks] == case["net"]
