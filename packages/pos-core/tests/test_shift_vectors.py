"""The shared corte vectors (`packages/api-contracts/vectors/shift_report.json`) are the ones the
server works out today, so the tablet's test (`apps/app/src/local/shiftReport.vectors.test.ts`)
checks itself against the server's rules, not against a stale copy."""

import json

from build_shift_vectors import CASES, TARGET, build


def test_the_vectors_file_is_what_the_server_works_out() -> None:
    assert TARGET.read_text(encoding="utf-8") == build(), (
        "run packages/pos-core/tests/build_shift_vectors.py"
    )


def test_the_vectors_cover_the_cases_the_tablet_must_match() -> None:
    cases = {c["name"]: c for c in json.loads(TARGET.read_text(encoding="utf-8"))["cases"]}
    assert len(CASES) >= 6
    day = cases["closed_day"]["expected"]
    assert (day["orders_closed"], day["orders_cancelled"], day["orders_reopened"]) == (2, 1, 1)
    assert (day["courtesies"], day["voids_count"]) == (3000, 2)
    kept = cases["payment_reversed_after_close"]["expected"]
    assert [m["method"] for m in kept["by_method"]] == ["cash", "card"]
    assert cases["split_across_shifts_first"]["expected"]["paid_not_in_sales"] == 11000
