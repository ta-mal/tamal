"""Builds `packages/api-contracts/vectors/shift_recount.json`: the cash a drawer should hold when
it is counted again after its close (contract 03 section 5.1 rule 6, #1028), from the same
documents, for every implementation.

    uv run python packages/pos-core/tests/shift_vectors_recount.py

Each case is a closed shift, the location's other shifts and the orders as the server holds them
now. `expected_cash` is what the server's `expected_cash_of` sums from all of them: the cash a
recount is counted against. The shift's own `close.expected_cash` is what its device summed when
it closed, from the payments taken by then (`_as_of`). The tablet (`recountShift`, with
`cashAfterClose`) must write the same `expected_cash` into the recount from what it holds.
"""

import json
from pathlib import Path
from uuid import UUID

from pos_documents import LOC, at, order, payment, reversal, shift, shift_close, uid

from tamal_contracts import pos as p
from tamal_pos_core.shifts import expected_cash_of

TARGET = Path(__file__).resolve().parents[2] / "api-contracts" / "vectors" / "shift_recount.json"
S1, S2 = uid(8, 1), uid(8, 2)
CLOSE_AT = 200
Case = tuple[str, str, p.Shift, list[p.Shift], list[p.Order]]


def _sale(n: int, *payments: p.Payment) -> p.Order:
    return order(payments=list(payments), id=uid(9, n), folio=f"A-{n:04d}")


def _as_of(orders: list[p.Order], t: float) -> list[p.Order]:
    """The orders as a device that closed at `t` held them: later payments and reversals not yet."""
    held = []
    for doc in orders:
        pays = [
            pay.model_copy(update={"reversal": None})
            if pay.reversal is not None and pay.reversal.at > at(t)
            else pay
            for pay in doc.payments
            if pay.created_at <= at(t)
        ]
        held.append(doc.model_copy(update={"payments": pays}))
    return held


def _closed(orders: list[p.Order], others: list[p.Shift], **close: object) -> p.Shift:
    """Shift 1, closed at `CLOSE_AT` with the sum its device made then."""
    base = shift(1, close=shift_close(CLOSE_AT, counted=0))
    summed = expected_cash_of(base, _as_of(orders, CLOSE_AT), [], shifts=others)
    kept = base.close
    assert kept is not None
    return base.model_copy(
        update={"close": kept.model_copy(update={"expected_cash": summed, **close})}
    )


def _cases() -> list[Case]:
    before = _sale(1, payment(1, 5000, method="cash", t=100, shift_id=S1))
    card = _sale(2, payment(2, 9000, t=110, shift_id=S1))
    late = _sale(3, payment(3, 6000, method="cash", t=260, tip=400, shift_id=S1))
    late_card = _sale(4, payment(4, 3000, t=262, shift_id=S1))
    late_reversed = _sale(
        5, payment(5, 7000, method="cash", t=264, shift_id=S1).model_copy(
            update={"reversal": reversal(270)}
        )
    )  # fmt: skip
    refunded = _sale(
        6, payment(6, 2000, method="cash", t=120, shift_id=S1).model_copy(
            update={"reversal": reversal(280)}
        )
    )  # fmt: skip
    later = _sale(7, payment(7, 1500, method="cash", t=330, shift_id=S1))
    cases: list[Case] = []

    def add(name: str, why: str, mine: p.Shift, others: list[p.Shift], docs: list[p.Order]) -> None:
        cases.append((name, why, mine, others, docs))

    alone = [before, card, late, late_card]
    add("late_cash_stays_in_the_closed_drawer",
        "Cash and its tip taken into the shift after its close, with no shift open after it, is "
        "in its drawer: a recount has it. A card payment taken after the close is not cash.",
        _closed(alone, []), [], alone)  # fmt: skip
    nothing = [before, card]
    add("nothing_after_the_close",
        "Nothing changed after the close: a recount is counted against the close's own sum.",
        _closed(nothing, []), [], nothing)  # fmt: skip
    next_one = shift(2, opened_at=at(250), business_date=shift(1).business_date)
    handed = [before, card, late]
    add("late_cash_in_the_next_drawer",
        "A payment taken after the close while the register's next shift is open is that "
        "shift's money: the closed shift's recount does not have it.",
        _closed(handed, [next_one]), [next_one], handed)  # fmt: skip
    reversed_ = [before, late, late_reversed, refunded]
    add("late_cash_reversed_and_a_refund_after_the_close",
        "Cash taken after the close and reversed is in no money; a payment taken before the "
        "close and refunded after it stays in the money the cashier counted.",
        _closed(reversed_, []), [], reversed_)  # fmt: skip
    again = [before, late, later]
    base = _closed([before, late], [])
    recounted = base.close
    assert recounted is not None
    add("a_second_recount_adds_only_what_came_after_the_first",
        "The standing close is a recount made at 300 that already had the cash of 260: only the "
        "cash taken after it, at 330, is added.",
        base.model_copy(update={"close": recounted.model_copy(update={
            "at": at(300), "recount_reason": "Conté mal",
            "expected_cash": expected_cash_of(
                base, _as_of(again, 300), [], shifts=[]
            ),
        })}), [], again)  # fmt: skip
    return cases


def build() -> str:
    cases = []
    for name, why, mine, others, docs in _cases():
        cases.append(
            {
                "name": name,
                "why": why,
                "shift_id": str(mine.id),
                "shifts": [s.model_dump(mode="json") for s in [mine, *others]],
                "orders": [o.model_dump(mode="json") for o in docs],
                "closed_weekdays": [],
                "expected_cash": expected_cash_of(mine, docs, [], shifts=others),
            }
        )
    names = [c["name"] for c in cases]
    assert len(set(names)) == len(names), "case names must be unique"
    doc = {
        "about": "Contract 03 section 5.1 rule 6 (#1028). For each case, a recount of the shift "
        "`shift_id` of `shifts` is counted against `expected_cash`: the cash of the close that "
        "stands, plus the cash of its drawer taken after that close and still live.",
        "cases": cases,
    }
    return json.dumps(doc, indent=1, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    TARGET.write_text(build(), encoding="utf-8")
    print(f"wrote {TARGET}")
    _ = (LOC, UUID)
