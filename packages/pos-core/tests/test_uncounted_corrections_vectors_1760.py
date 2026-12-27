"""#1760 (proposed, recommended default "corrige-su-cajon"): the shared vectors of which
corrections count in a drawer (`vectors/uncounted_corrections.json`), the same the tablet's
`uncountedCorrections.vectors.test.ts` and the paper corte's `uncounted.vectors.test.ts` read, so
the server's corte, Caja and the printed corte agree in every order of arrival."""

import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CASHIER, at, shift

from tamal_contracts import pos as p
from tamal_pos_core.correction_chain import uncounted_corrections
from tamal_pos_core.shifts import expected_cash_of

VECTORS = json.loads((Path(__file__).parent / "vectors/uncounted_corrections.json").read_text())
A = shift(1).model_copy(update={"opening_float": VECTORS["float"]})
B = shift(2, device_id=UUID(int=21))


def _id(n: int) -> UUID:
    return UUID(f"00000000-0000-4000-8000-{n:012d}")


def _movement(row: dict[str, Any]) -> p.CashMovement:
    drawer = A if row["drawer"] == "A" else B
    kind = p.CashMovementKind(row["kind"])
    payout = kind is p.CashMovementKind.tip_payout
    return p.CashMovement(
        id=_id(row["n"]),
        shift_id=drawer.id,
        kind=kind,
        amount=row["amount"],
        reason_code="waiter_card_tips" if payout else "error_de_captura",
        corrects_id=_id(row["corrects"]) if "corrects" in row else None,
        from_staff_id=UUID(int=11) if payout else None,
        covers_payment_ids=[UUID(int=8001)] if payout else None,
        created_at=at(40),
        created_by=CASHIER,
        device_id=drawer.device_id,
        flags=[p.SyncFlag.tip_amount_mismatch] if row.get("marked") else [],
    )


def _uncounted(moves: list[p.CashMovement]) -> dict[str, str]:
    own = [m for m in moves if m.shift_id == A.id]
    return {str(int(str(i)[-12:])): why for i, why in uncounted_corrections(own).items()}


def _drawer(moves: list[p.CashMovement]) -> int:
    return expected_cash_of(A, [], moves, shifts=[A, B])


@pytest.mark.parametrize("case", VECTORS["cases"], ids=[c["name"] for c in VECTORS["cases"]])
def test_the_vectors(case: dict[str, Any]) -> None:
    moves = [_movement(row) for row in case["movements"]]
    assert _uncounted(moves) == case["uncounted"]
    assert _drawer(moves) == case["drawer"]
    # in any order: the reader walks a set
    assert _uncounted(moves[::-1]) == case["uncounted"]
    assert _drawer(moves[::-1]) == case["drawer"]
    for arrived in case.get("arrivals", []):
        some = [m for m in moves if int(str(m.id)[-12:]) in arrived]
        early = _uncounted(some)
        left_out = {str(n) for n in arrived} & set(case["uncounted"])
        assert left_out <= set(early), (arrived, early)
