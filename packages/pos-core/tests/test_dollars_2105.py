"""TM-2105 (proposed, recommended default, waiter loop r116): payments in US dollars.

- A new dollar payment whose rate is not one the location's dollar rate for the order's business
  day stood at around the payment's `created_at` (within the clock skew tolerance), or whose
  `tendered` is not its dollars' peso value, is stored as it came and flagged
  `dollar_rate_mismatch` (sticky, holds nothing). A sale already made is never refused.
- The corte: pesos and dollars apart (`expected_cash_of`, `expected_usd_of`, `shift_report`), the
  shared cases in `vectors/dollars.json`, read by the tablet too.
"""

import datetime as dt
import json
from dataclasses import replace
from decimal import Decimal as D
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    LOC,
    MANAGER,
    T0,
    WAITER,
    at,
    cash,
    line,
    order,
    reversal,
    shift,
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.money import usd_value
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import expected_cash_of, merge_order
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_usd_of, standing_usd_count

VECTORS = json.loads((Path(__file__).parent / "vectors/dollars.json").read_text())
DAY = T0.date()


# The rate's history -------------------------------------------------------------------------


def _rate(rate: str | None, t: float, *, day: dt.date = DAY, loc: UUID = LOC) -> p.DollarRate:
    return p.DollarRate(
        location_id=loc,
        business_date=day,
        rate=None if rate is None else D(rate),
        set_at=at(t),
        set_by=MANAGER,
    )


def _dollar_payment(
    n: int = 1, *, rate: str = "17.25", usd: int = 2000, t: float = 600, tendered: int | None = None
) -> p.Payment:
    worth = usd_value(usd, D(rate)) if tendered is None else tendered
    return p.Payment(
        id=uid(6, n),
        check_id=uid(1, 1),
        shift_id=uid(8, 1),
        method=p.PaymentMethod.cash,
        amount=min(worth, 30000),
        tendered=worth,
        change=max(0, worth - 30000),
        usd=p.UsdTender(amount=usd, rate=D(rate)),
        created_at=at(t),
        created_by=CASHIER,
        device_id=UUID(int=20),
    )


def _push(rates: list[p.DollarRate] | None, pay: p.Payment, stored: p.Order | None = None) -> Any:
    ctx = replace(CTX, dollar_rates=rates)
    pushed = order([line(1, 30000)], payments=[pay], t=(pay.created_at - T0).total_seconds())
    merged = merge_order(stored, pushed, ctx)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged


def test_a_payment_at_the_rate_that_stands_is_not_flagged() -> None:
    merged = _push([_rate("17.25", 0)], _dollar_payment())
    assert SyncFlag.dollar_rate_mismatch not in merged.result.flags
    assert merged.document.payments[0].usd == p.UsdTender(amount=2000, rate=D("17.25"))


def test_with_no_rate_history_known_the_flag_is_never_raised() -> None:
    merged = _push(None, _dollar_payment())
    assert SyncFlag.dollar_rate_mismatch not in merged.result.flags


def test_a_dollar_payment_with_no_rate_set_that_day_is_stored_and_flagged() -> None:
    yesterday = DAY - dt.timedelta(days=1)
    for rates in (
        [],
        [_rate("17.25", -86400, day=yesterday)],
        [_rate("17.25", 0, loc=UUID(int=2))],
    ):
        merged = _push(rates, _dollar_payment())
        assert SyncFlag.dollar_rate_mismatch in merged.result.flags, rates
        assert merged.document.payments[0].tendered == 34500  # as it came


def test_a_dollar_payment_after_dollars_were_turned_off_is_flagged() -> None:
    merged = _push([_rate("17.25", 0), _rate(None, 300)], _dollar_payment(t=900))
    assert SyncFlag.dollar_rate_mismatch in merged.result.flags


def test_an_old_rate_is_stored_with_its_own_peso_value_and_flagged_never_refused() -> None:
    merged = _push([_rate("17.25", 0), _rate("18", 300)], _dollar_payment(t=900))
    assert SyncFlag.dollar_rate_mismatch in merged.result.flags
    kept = merged.document.payments[0]
    assert kept.usd is not None and kept.usd.rate == D("17.25")
    assert kept.tendered == 34500


def test_a_rate_changed_within_the_clock_skew_tolerance_is_either_one() -> None:
    rates = [_rate("17.25", 0), _rate("18", 600)]
    # set 2 minutes after the payment (tolerance 5): the tablet may not have pulled the new one
    for rate in ("17.25", "18"):
        merged = _push(rates, _dollar_payment(rate=rate, t=480))
        assert SyncFlag.dollar_rate_mismatch not in merged.result.flags, rate
    # set 10 minutes before the payment: only the new one stands
    merged = _push(rates, _dollar_payment(rate="17.25", t=1200))
    assert SyncFlag.dollar_rate_mismatch in merged.result.flags


def test_a_rate_set_only_after_the_window_does_not_count() -> None:
    merged = _push([_rate("17.25", 1200)], _dollar_payment(t=600))
    assert SyncFlag.dollar_rate_mismatch in merged.result.flags


def test_a_tendered_that_is_not_the_dollars_peso_value_is_flagged() -> None:
    merged = _push([_rate("17.25", 0)], _dollar_payment(tendered=34000))
    assert SyncFlag.dollar_rate_mismatch in merged.result.flags
    assert merged.document.payments[0].tendered == 34000  # stored as it came


def test_the_flag_stays_on_a_later_push() -> None:
    rates = [_rate("17.25", 0), _rate("18", 300)]
    first = _push(rates, _dollar_payment(t=900))
    assert SyncFlag.dollar_rate_mismatch in first.result.flags
    again = _push(rates, _dollar_payment(t=900), stored=first.document)
    assert SyncFlag.dollar_rate_mismatch in again.result.flags
    # a payment the server holds is never checked again, even against a history that would pass
    later = _push([_rate("17.25", 0)], _dollar_payment(t=900), stored=first.document)
    assert SyncFlag.dollar_rate_mismatch in later.result.flags


def test_a_held_payment_is_not_checked_again() -> None:
    clean = _push(None, _dollar_payment(t=900))
    assert SyncFlag.dollar_rate_mismatch not in clean.result.flags
    again = _push([_rate("18", 0)], _dollar_payment(t=900), stored=clean.document)
    assert SyncFlag.dollar_rate_mismatch not in again.result.flags


def test_a_peso_payment_is_never_flagged() -> None:
    pay = _dollar_payment().model_copy(update={"usd": None})
    merged = _push([], pay)
    assert SyncFlag.dollar_rate_mismatch not in merged.result.flags


# The shared cases ---------------------------------------------------------------------------


@pytest.mark.parametrize("case", VECTORS["rounding"], ids=lambda c: c["name"])
def test_the_shared_rounding_cases(case: dict[str, Any]) -> None:
    assert usd_value(case["usd_cents"], D(case["rate"])) == case["pesos"]


_REVERSED: dict[str | None, Any] = {
    None: lambda n: None,
    "before_close": lambda n: reversal(120 + n),  # the close is at second 300
    "after_close": lambda n: reversal(400 + n),
}


def _case_payment(spec: dict[str, Any]) -> p.Payment:
    usd = spec["usd"]
    return p.Payment(
        id=uid(6, spec["id"]),
        check_id=uid(1, 1),
        shift_id=uid(8, 1),
        method=p.PaymentMethod(spec["method"]),
        amount=spec["amount"],
        tip=spec["tip"],
        tendered=spec["tendered"],
        change=spec["change"],
        usd=None if usd is None else p.UsdTender(amount=usd["amount"], rate=D(usd["rate"])),
        at_table=spec["at_table"],
        created_at=at(60 + spec["id"]),
        created_by=WAITER if spec["at_table"] else CASHIER,
        device_id=UUID(int=20),
        reversal=_REVERSED[spec["reversed"]](spec["id"]),
    )


def _world(case: dict[str, Any]) -> tuple[p.Shift, list[p.Order], list[p.CashMovement]]:
    pays = [_case_payment(spec) for spec in case["payments"]]
    total = sum(x.amount for x in pays)
    document = order([line(1, total)], payments=pays, t=200)
    close = None
    if "close" in case:
        counted = case["close"]
        close = p.ShiftClose(
            at=at(300),
            by=CASHIER,
            counted_cash=counted["counted_cash"],
            expected_cash=counted["counted_cash"],
            difference=0,
            counted_usd=counted["counted_usd"],
        )
    drawer = shift(1, close=close, opening_float=case["opening_float"])
    receipts = [
        cash(
            n,
            r["amount"],
            shift_id=drawer.id,
            t=150 + n,
            kind=p.CashMovementKind.cash_in,
            reason_code="waiter_hand_in",
            from_staff_id=WAITER,
            covers_payment_ids=[uid(6, i) for i in r["covers"]],
        )
        for n, r in enumerate(case["receipts"], 1)
    ]
    corrections = [
        cash(
            50 + n,
            r["correction"],
            shift_id=drawer.id,
            t=160 + n,
            kind=p.CashMovementKind.correction,
            reason_code="typo",
            corrects_id=uid(5, n),
        )
        for n, r in enumerate(case["receipts"], 1)
        if r.get("correction") is not None
    ]
    return drawer, [document], receipts + corrections


@pytest.mark.parametrize("case", VECTORS["corte"], ids=lambda c: c["name"])
def test_the_shared_corte_cases(case: dict[str, Any]) -> None:
    drawer, orders, movements = _world(case)
    expect = case["expect"]
    assert expected_cash_of(drawer, orders, movements, shifts=[drawer]) == expect["expected_cash"]
    assert expected_usd_of(drawer, orders, movements, shifts=[drawer]) == expect["expected_usd"]
    report = shift_report(
        drawer, orders, movements, location_name="Centro", names={}, shifts=[drawer]
    )
    assert report.expected_cash == expect["expected_cash"]
    assert report.expected_usd == expect["expected_usd"]
    assert report.counted_usd == expect["counted_usd"]
    assert report.usd_difference == expect["usd_difference"]
    # a dollar payment is cash at its peso value: `by_method` and the sales are unchanged
    cash_row = next((m for m in report.by_method if m.method is p.PaymentMethod.cash), None)
    counted_cash = [
        x
        for x in orders[0].payments
        if x.method is p.PaymentMethod.cash and not x.at_table and x.reversal is None
    ]
    if counted_cash:
        assert cash_row is not None
        assert cash_row.amount == sum(x.amount for x in counted_cash)


def _left_world(
    case: dict[str, Any],
) -> tuple[p.Shift, p.Shift, list[p.Order], list[p.CashMovement]]:
    """Shift 1 closes leaving the waiter's at-table payment with her; shift 2, opened after on
    another register, receives what shift 1 left with her (`from_shift_id`)."""
    pay = _case_payment(case["payment"])
    document = order([line(1, pay.amount)], payments=[pay], t=200)
    left = case["left"]
    close = p.ShiftClose(
        at=at(300),
        by=CASHIER,
        counted_cash=case["opening_float"],
        expected_cash=case["opening_float"],
        difference=0,
        hand_ins_left=[
            p.HandInLeft(
                staff_id=WAITER,
                amount=left["amount"],
                payments=[
                    p.LeftPayment(payment_id=uid(6, x["id"]), amount=x["amount"])
                    for x in left["payments"]
                ],
            )
        ],
    )
    first = shift(1, close=close, opening_float=case["opening_float"])
    second = shift(
        2, opened_at=at(350), device_id=UUID(int=21), opening_float=case["opening_float"]
    )
    receipts = [
        cash(
            n,
            r["amount"],
            shift_id=second.id,
            t=400 + n,
            kind=p.CashMovementKind.cash_in,
            reason_code="waiter_hand_in",
            from_staff_id=WAITER,
            from_shift_id=first.id,
        )
        for n, r in enumerate(case["receipts"], 1)
    ]
    return first, second, [document], receipts


@pytest.mark.parametrize("case", VECTORS["left_cash"], ids=lambda c: c["name"])
def test_the_shared_left_cash_cases(case: dict[str, Any]) -> None:
    first, second, orders, movements = _left_world(case)
    both = [first, second]
    expect = case["expect"]
    assert expected_cash_of(second, orders, movements, shifts=both) == expect["expected_cash"]
    assert expected_usd_of(second, orders, movements, shifts=both) == expect["expected_usd"]
    assert expected_usd_of(first, orders, movements, shifts=both) == 0
    report = shift_report(second, orders, movements, location_name="Centro", names={}, shifts=both)
    assert (report.expected_cash, report.expected_usd) == (
        expect["expected_cash"],
        expect["expected_usd"],
    )


def test_a_left_receipt_corrected_below_what_she_left_brings_no_dollars() -> None:
    case = VECTORS["left_cash"][0]
    first, second, orders, movements = _left_world(case)
    fix = cash(
        60, -1000, shift_id=second.id, t=500, kind=p.CashMovementKind.correction,
        reason_code="typo", corrects_id=movements[0].id,
    )  # fmt: skip
    both = [first, second]
    assert expected_usd_of(second, orders, [*movements, fix], shifts=both) == 0


def test_a_reversal_stored_after_the_close_never_takes_dollars_out_of_it() -> None:
    """A backdated reversal (its `at` inside the closed shift) that the server stored after the
    close (`late_reversals`) leaves the closed corte's dollars as they were."""
    case = next(
        c for c in VECTORS["corte"] if c["name"] == "at-table dollar payment received by a receipt"
    )
    drawer, orders, movements = _world(case)
    pay = orders[0].payments[0]
    backdated = orders[0].model_copy(
        update={"payments": [pay.model_copy(update={"reversal": reversal(200)})]}
    )
    late = frozenset({pay.id})
    assert expected_usd_of(drawer, [backdated], movements, shifts=[drawer]) == 0
    got = expected_usd_of(drawer, [backdated], movements, shifts=[drawer], late_reversals=late)
    assert got == 2000


def test_a_recount_with_no_dollar_count_keeps_the_closes() -> None:
    case = VECTORS["corte"][0]
    drawer, _, _ = _world(case)
    assert drawer.close is not None and drawer.close.counted_usd == 2000
    recount = drawer.close.model_copy(
        update={"at": at(320), "counted_usd": None, "recount_reason": "otra vez"}
    )
    again = drawer.model_copy(
        update={"recount": p.ShiftReceived(device_id=None, received_at=at(321), close=recount)}
    )
    assert standing_usd_count(again) == 2000
    counted = again.model_copy(
        update={
            "recount": p.ShiftReceived(
                device_id=None,
                received_at=at(321),
                close=recount.model_copy(update={"counted_usd": 1500}),
            )
        }
    )
    assert standing_usd_count(counted) == 1500


def test_a_dollar_payment_of_another_shift_is_not_in_this_drawer() -> None:
    case = VECTORS["corte"][0]
    drawer, orders, movements = _world(case)
    other = shift(2)
    assert expected_usd_of(other, orders, movements, shifts=[drawer, other]) == 0


def test_a_receipt_of_another_waiter_does_not_bring_her_dollars() -> None:
    case = next(c for c in VECTORS["corte"] if c["name"].startswith("at-table dollar payment rec"))
    drawer, orders, movements = _world(case)
    wrong = [m.model_copy(update={"from_staff_id": MANAGER}) for m in movements]
    assert expected_usd_of(drawer, orders, wrong, shifts=[drawer]) == 0


def test_two_receipts_naming_one_payment_bring_its_dollars_once() -> None:
    case = next(c for c in VECTORS["corte"] if c["name"].startswith("at-table dollar payment rec"))
    drawer, orders, movements = _world(case)
    twice = [*movements, movements[0].model_copy(update={"id": uid(5, 99)})]
    assert expected_usd_of(drawer, orders, twice, shifts=[drawer]) == 2000
    # and take its peso value off the pesos once (the second receipt's pesos are #1511's rule)
    assert expected_cash_of(drawer, orders, twice, shifts=[drawer]) == 95500
