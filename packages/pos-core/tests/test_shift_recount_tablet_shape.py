"""#1019: the recount the tablet builds goes through the server's merge as a recount.

The tablet (`apps/app/src/local/shiftDocs.ts`, `recountShift`) sends the shift as plain JSON: ISO
instants, `recount: null`, `flags: []`, and a `close` that carries `recount_reason` and
`opening_float`. Every other recount test builds its documents with the Python helpers; this one
parses the tablet's own shape, so a field the tablet writes differently shows up here.

Money in centavos: 100000 is $1,000.00.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import CASHIER, CTX, LOC, MANAGER, STAFF

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_shift
from tamal_pos_core.shifts import standing_count

TABLET = UUID(int=20)
SHIFT_ID = "00000000-0000-0000-0000-000000000333"


def tablet_shift(close: dict[str, object], updated_at: str) -> p.Shift:
    """A closed shift as the tablet's JSON has it (`Shift` of `@tamal/api-client`)."""
    return p.Shift.model_validate(
        {
            "id": SHIFT_ID,
            "location_id": str(LOC),
            "device_id": str(TABLET),
            "business_date": "2026-12-15",
            "opened_at": "2026-12-15T18:00:00.000Z",
            "opened_by": str(CASHIER),
            "opening_float": 100000,
            "status": "closed",
            "close": close,
            "updated_at": updated_at,
            "flags": [],
            "recount": None,
        }
    )


def counted(cents: int) -> list[dict[str, int]]:
    return [{"denomination": 50000, "count": cents // 50000}]


def test_the_closers_recount_in_the_tablets_shape_stands_without_a_flag() -> None:
    ctx = replace(CTX, device_id=TABLET, staff=STAFF)
    first = tablet_shift(
        {
            "at": "2026-12-15T22:00:00.000Z",
            "by": str(CASHIER),
            "counted": counted(50000),
            "counted_cash": 50000,
            "expected_cash": 100000,
            "difference": -50000,
            "opening_float": 100000,
        },
        "2026-12-15T22:00:00.000Z",
    )
    stored = merge_shift(None, first, ctx).document
    assert stored is not None and standing_count(stored) == 50000

    again = tablet_shift(
        {
            "at": "2026-12-15T22:05:00.001Z",
            "by": str(CASHIER),
            "counted": counted(100000),
            "counted_cash": 100000,
            "expected_cash": 100000,
            "difference": 0,
            "opening_float": 100000,
            "recount_reason": "Faltó un billete de $500",
            # #175: the closer saw the result, so a manager allows the recount (proofs unchecked)
            "authorized_by": str(MANAGER),
        },
        "2026-12-15T22:05:00.001Z",
    )
    answer = merge_shift(stored, again, ctx)
    assert answer.result.outcome is PushOutcome.merged
    assert answer.result.flags == []
    assert answer.document is not None
    assert standing_count(answer.document) == 100000  # the recount stands
    assert answer.document.close is not None
    assert answer.document.close.counted_cash == 50000  # the kept close never changes


def test_a_managers_recount_in_the_tablets_shape_stands_too() -> None:
    ctx = replace(CTX, device_id=TABLET, staff=STAFF)
    first = tablet_shift(
        {
            "at": "2026-12-15T22:00:00.000Z",
            "by": str(CASHIER),
            "counted": counted(50000),
            "counted_cash": 50000,
            "expected_cash": 100000,
            "difference": -50000,
            "opening_float": 100000,
        },
        "2026-12-15T22:00:00.000Z",
    )
    stored = merge_shift(None, first, ctx).document
    by_manager = tablet_shift(
        {
            "at": "2026-12-15T22:10:00.000Z",
            "by": str(MANAGER),
            "counted": counted(100000),
            "counted_cash": 100000,
            "expected_cash": 100000,
            "difference": 0,
            "opening_float": 100000,
            "recount_reason": "Revisión del gerente",
        },
        "2026-12-15T22:10:00.000Z",
    )
    answer = merge_shift(stored, by_manager, ctx)
    assert answer.result.flags == []
    assert answer.document is not None and standing_count(answer.document) == 100000
