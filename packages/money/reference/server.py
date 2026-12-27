"""The server's answers, for the tests of @tamal/money (packages/money/src/*.test.ts).

The TypeScript engine must give exactly the centavos of `tamal_contracts.money`. This script
is how a Vitest test asks Python: one JSON request per line on stdin, one JSON answer per line
on stdout, until stdin closes.

    uv run python packages/money/reference/server.py

Requests (`op`):
- `order`: validate the document as the API does and recompute it (`compute_order`).
- `push`: what `/v1/pos/sync/push` does with it as a new order (`merge_order`): the outcome,
  the flags and the stored document.
- `split_evenly`, `allocate`, `tax_included`, `discount_amount`, `round_half_up`,
  `expected_cash`, `tip_suggestions`: the function of that name.

An answer is `{"ok": true, ...}` or `{"ok": false, "error": ...}`. Not ok means the server
refuses the input: a `ValueError` (which a Pydantic validation error is) or an
`ArithmeticError`, the same two that `merge_order` turns into a rejected document. Integers
that may be beyond what a JSON number carries exactly in JavaScript travel as strings.
"""

import json
import sys
from decimal import Decimal
from typing import Any

from pydantic import TypeAdapter

from tamal_contracts import money
from tamal_contracts.common import Pct, Rate
from tamal_contracts.pos import Discount, Order
from tamal_pos_core import UNCHECKED, PushContext, merge_order

_RATE: TypeAdapter[Decimal] = TypeAdapter(Rate)
_PERCENTS: TypeAdapter[list[Decimal]] = TypeAdapter(list[Pct])


def _order(request: dict[str, Any]) -> dict[str, Any]:
    document = Order.model_validate(request["order"])
    return {"order": money.compute_order(document).model_dump(mode="json")}


def _push(request: dict[str, Any]) -> dict[str, Any]:
    document = Order.model_validate(request["order"])
    # The totals reference merges one order on its own: there is no push, so no token to name
    # the device, and PIN proofs are not what it checks.
    context = PushContext(
        location_id=document.location_id, device_id=document.device_id, proof_keys=UNCHECKED
    )
    merged = merge_order(None, document, context)
    return {
        "outcome": merged.result.outcome.value,
        "flags": [flag.value for flag in merged.result.flags],
        "order": None if merged.document is None else merged.document.model_dump(mode="json"),
    }


def _split_evenly(request: dict[str, Any]) -> dict[str, Any]:
    parts = money.split_evenly(int(request["total"]), int(request["parts"]))
    return {"result": [str(part) for part in parts]}


def _allocate(request: dict[str, Any]) -> dict[str, Any]:
    shares = money.allocate(int(request["total"]), [int(w) for w in request["weights"]])
    return {"result": [str(share) for share in shares]}


def _tax_included(request: dict[str, Any]) -> dict[str, Any]:
    rate = _RATE.validate_python(request["rate"])
    return {"result": str(money.tax_included(int(request["net"]), rate))}


def _discount_amount(request: dict[str, Any]) -> dict[str, Any]:
    raw = request["discount"]
    discount = None if raw is None else Discount.model_validate(raw)
    # #1744: the line's quantity, for a courtesy on some of its units (left out: the order's)
    qty = request.get("qty")
    amount = money.discount_amount(
        int(request["base"]), discount, qty=None if qty is None else Decimal(qty)
    )
    return {"result": str(amount)}


def _round_half_up(request: dict[str, Any]) -> dict[str, Any]:
    return {"result": str(money.round_half_up(Decimal(request["value"])))}


def _expected_cash(request: dict[str, Any]) -> dict[str, Any]:
    names = ("opening_float", "cash_payments", "cash_in", "cash_out", "withdrawals", "corrections")
    return {"result": str(money.expected_cash(*(int(request[name]) for name in names)))}


def _tip_suggestions(request: dict[str, Any]) -> dict[str, Any]:
    # The percents as the API reads them (`PosSettings.tip_presets_pct`).
    percents = _PERCENTS.validate_python(request["percents"])
    return {"result": [str(tip) for tip in money.tip_suggestions(int(request["total"]), percents)]}


_OPS = {
    "order": _order,
    "push": _push,
    "split_evenly": _split_evenly,
    "allocate": _allocate,
    "tax_included": _tax_included,
    "discount_amount": _discount_amount,
    "round_half_up": _round_half_up,
    "expected_cash": _expected_cash,
    "tip_suggestions": _tip_suggestions,
}


def answer(request: dict[str, Any]) -> dict[str, Any]:
    try:
        return {"ok": True, **_OPS[request["op"]](request)}
    except (ValueError, ArithmeticError) as refused:
        return {"ok": False, "error": f"{type(refused).__name__}: {refused}"}


def main() -> None:
    for line in sys.stdin:
        if line.strip():
            sys.stdout.write(json.dumps(answer(json.loads(line))) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
