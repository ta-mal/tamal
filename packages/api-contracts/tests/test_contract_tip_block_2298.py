"""TM-2298 (proposed, recommended default (blind loop r160)): the corte says the cash tips waiters
kept (`ShiftReport.tips_kept_by_waiters`) and whom the drawer owes tips
(`ShiftReport.tips_owed_by_waiter`). A report from before it has neither (0 and an empty list),
and the shared corte vectors carry both, for the server and the tablet alike."""

import json
from pathlib import Path
from uuid import uuid4

import pytest
from pydantic import ValidationError

from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX, ShiftReport, WaiterTipsOwed

VECTORS = Path(__file__).resolve().parents[1] / "vectors" / "shift_report.json"
OPENAPI = Path(__file__).resolve().parents[1] / "openapi" / "tamal.v1.json"


def test_an_older_report_reads_as_nothing_kept_and_nobody_owed() -> None:
    one = json.loads(VECTORS.read_text())["cases"][0]["expected"]
    for name in ("tips_kept_by_waiters", "tips_owed_by_waiter", "tips_owed_by_waiter_omitted"):
        one.pop(name, None)
    old = ShiftReport.model_validate(one)
    assert (old.tips_kept_by_waiters, old.tips_owed_by_waiter) == (0, [])
    assert old.tips_owed_by_waiter_omitted == 0
    ana = uuid4()
    back = ShiftReport.model_validate(
        one | {"tips_owed_by_waiter": [{"staff_id": str(ana), "amount": 2550}]}
    )
    assert back.tips_owed_by_waiter == [WaiterTipsOwed(staff_id=ana, amount=2550)]


def test_a_row_is_never_negative_and_the_list_is_capped() -> None:
    with pytest.raises(ValidationError):
        WaiterTipsOwed(staff_id=uuid4(), amount=-1)
    assert ShiftReport.model_fields["tips_owed_by_waiter"].metadata[0].max_length == (
        SHIFT_REPORT_LIST_MAX
    )


def test_the_vectors_carry_both_and_the_rows_sum_to_the_owed_tips() -> None:
    cases = {c["name"]: c["expected"] for c in json.loads(VECTORS.read_text())["cases"]}
    owed = cases["drawer_tips_owed"]
    assert owed["tips_kept_by_waiters"] == 6000  # Pedro's cash tip taken at the table
    rows = owed["tips_owed_by_waiter"]
    assert len(rows) == 2  # Pedro's card tip and Ana's cash tip at the register
    assert sum(r["amount"] for r in rows) == owed["tips_owed_to_waiters"]
    assert [r["amount"] for r in rows] == sorted((r["amount"] for r in rows), reverse=True)
    # a tip paid and then reversed: its payout is taken off as outside this corte's tips
    spei = cases["drawer_tips_not_cash"]
    assert 0 < spei["tips_paid_outside"] <= spei["tips_paid_to_waiters"]
    # a payout to the wrong waiter pays no tip: not outside, "Pagadas sin propina"
    assert (owed["tips_paid_outside"], owed["tips_paid_unmatched"]) == (0, 2000)
    held = cases["drawer_tips_payouts_unmatched"]
    assert (held["tips_paid_outside"], held["tips_paid_unmatched"]) == (0, 500 + 5790 + 700)


def test_the_openapi_file_carries_them() -> None:
    schemas = json.loads(OPENAPI.read_text())["components"]["schemas"]
    props = schemas["ShiftReport"]["properties"]
    assert props["tips_owed_by_waiter"]["type"] == "array"
    assert props["tips_kept_by_waiters"]["type"] == "integer"
    assert props["tips_paid_outside"]["type"] == "integer"
    assert props["tips_paid_unmatched"]["type"] == "integer"
    assert set(schemas["WaiterTipsOwed"]["required"]) == {"staff_id", "amount"}
