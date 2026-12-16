"""The shared recount vectors (`packages/api-contracts/vectors/shift_recount.json`) are the ones
the server works out today, so the tablet's test (`apps/app/src/local/shiftDocs.recount.test.ts`)
checks itself against the server's sum, not against a stale copy (#1028)."""

import json

from shift_vectors_recount import TARGET, build


def test_the_recount_vectors_file_is_what_the_server_works_out() -> None:
    assert TARGET.read_text(encoding="utf-8") == build(), (
        "run packages/pos-core/tests/shift_vectors_recount.py"
    )


def test_late_cash_is_in_the_recount_sum_and_other_money_is_not() -> None:
    cases = {c["name"]: c for c in json.loads(TARGET.read_text(encoding="utf-8"))["cases"]}

    def close_of(name: str) -> int:
        mine = next(s for s in cases[name]["shifts"] if s["id"] == cases[name]["shift_id"])
        return int(mine["close"]["expected_cash"])

    # the close summed 155000: float 150000 and 5000 cash; the late 6000 and 400 tip are added
    assert (
        close_of("late_cash_stays_in_the_closed_drawer"),
        cases["late_cash_stays_in_the_closed_drawer"]["expected_cash"],
    ) == (155000, 161400)
    assert cases["nothing_after_the_close"]["expected_cash"] == 155000
    assert cases["late_cash_in_the_next_drawer"]["expected_cash"] == 155000
    assert cases["late_cash_reversed_and_a_refund_after_the_close"]["expected_cash"] == 163400
