"""The server's answers, for the tests of @tamal/pos-documents (packages/pos-documents/src).

The device changes documents and merges them with the rules of `tamal_pos_core` ported to
TypeScript. This script is how a Vitest test asks the real ones: one JSON request per line on
stdin, one JSON answer per line on stdout, until stdin closes.

    uv run python packages/pos-documents/reference/server.py

Requests (`op`):
- `order`: validate an order as the API does and give it back as the API writes it.
- `merge`: what a push does (`merge_order`): `stored` is what the server holds (or null),
  `pushed` what a device sends. The answer has the outcome, the flags and the stored document.
- `shift`, `merge_shift`: the same two for a shift.
- `cash_movement`: validate a cash movement.
- `business_date`: the business date of an instant at a location.

An answer is `{"ok": true, ...}` or `{"ok": false, "error": ...}`. Not ok means the server
refuses the input: a `ValueError`, which a Pydantic validation error is.
"""

import datetime as dt
import json
import sys
from typing import Any

from pydantic import AwareDatetime, TypeAdapter

from tamal_contracts.pos import CashMovement, Order, Shift
from tamal_pos_core import PushContext, business_date, merge_order, merge_shift

_INSTANT: TypeAdapter[dt.datetime] = TypeAdapter(AwareDatetime)
_TIME: TypeAdapter[dt.time] = TypeAdapter(dt.time)


def _order(request: dict[str, Any]) -> dict[str, Any]:
    return {"order": Order.model_validate(request["order"]).model_dump(mode="json")}


def _merge(request: dict[str, Any]) -> dict[str, Any]:
    pushed = Order.model_validate(request["pushed"])
    raw = request.get("stored")
    stored = None if raw is None else Order.model_validate(raw)
    merged = merge_order(stored, pushed, PushContext(location_id=pushed.location_id))
    return {
        "outcome": merged.result.outcome.value,
        "flags": [flag.value for flag in merged.result.flags],
        "order": None if merged.document is None else merged.document.model_dump(mode="json"),
    }


def _shift(request: dict[str, Any]) -> dict[str, Any]:
    return {"shift": Shift.model_validate(request["shift"]).model_dump(mode="json")}


def _merge_shift(request: dict[str, Any]) -> dict[str, Any]:
    pushed = Shift.model_validate(request["pushed"])
    raw = request.get("stored")
    stored = None if raw is None else Shift.model_validate(raw)
    merged = merge_shift(stored, pushed, PushContext(location_id=pushed.location_id))
    return {
        "outcome": merged.result.outcome.value,
        "shift": None if merged.document is None else merged.document.model_dump(mode="json"),
    }


def _cash_movement(request: dict[str, Any]) -> dict[str, Any]:
    movement = CashMovement.model_validate(request["cash_movement"])
    return {"cash_movement": movement.model_dump(mode="json")}


def _business_date(request: dict[str, Any]) -> dict[str, Any]:
    at = _INSTANT.validate_python(request["at"])
    cutoff = _TIME.validate_python(request["cutoff"])
    return {"date": business_date(at, request["timezone"], cutoff).isoformat()}


_OPS = {
    "order": _order,
    "merge": _merge,
    "shift": _shift,
    "merge_shift": _merge_shift,
    "cash_movement": _cash_movement,
    "business_date": _business_date,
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
