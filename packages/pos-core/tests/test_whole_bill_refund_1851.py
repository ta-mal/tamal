"""#1851 (proposed, recommended default "devolver-toda", waiter loop r57): "Devolver toda la cuenta".

Mesa 1 closed: 2 Cerveza Corona at $45 and a Gringa at $85 ($175.00), paid by card with a 15% tip
($26.25). The guest comes back and asks for all of it. One reason, one manager's PIN: one
`dish_refunded` per payment with money left, all with the same `whole_bill_id`, the same dishes
and the same `at`; the rule reads them as one refund. Fixed clocks: `at(seconds)`.
"""

import json
from dataclasses import replace
from decimal import Decimal as D
from itertools import permutations
from typing import Any
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    MANAGER,
    TABLE,
    at,
    edit,
    event,
    line,
    order,
    payment,
    refund_authorization,
    uid,
)
from test_dish_refund_1679 import CHECKED, VECTORS, _corte, _refund, _with
from test_waiter_tips_1576 import OPEN

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.dish_refund import (
    Asked,
    LineFact,
    PaymentFact,
    refund_amount,
    refunds_off,
    standing_refunds,
)
from tamal_pos_core.whole_bill import Plan, plan, whole_bill_plan

CORONA, GRINGA = uid(2, 1), uid(2, 2)
WHOLE = uid(11, 1)


def _mesa1(*, split: bool = False) -> p.Order:
    """2 Coronas at $45 and a Gringa at $85: all on the card with a $26.25 tip, or $100 in cash
    then $75 by card with an $11.25 tip; closed."""
    doc = order(
        [line(1, 4500, "2", item=1), line(2, 8500, "1", item=2)], table_id=TABLE, folio="D-0057"
    )
    assert doc.totals.total == 17500
    pays = (
        [
            payment(1, 10000, method="cash", t=20, shift_id=OPEN.id),
            payment(2, 7500, tip=1125, t=21, shift_id=OPEN.id),
        ]
        if split
        else [payment(1, 17500, tip=2625, t=20, shift_id=OPEN.id)]
    )
    closing = event(1, "closed", t=22)
    return edit(
        doc, 22, payments=pays, status=p.OrderStatus.closed, closed_at=at(22), events=[closing]
    )


def _whole(
    doc: p.Order,
    *,
    n: int = 1,
    t: float = 60,
    device: int = 0,
    manager: UUID | None = MANAGER,
    whole: UUID = WHOLE,
    planned: Plan | None = None,
    **signed: Any,
) -> list[p.OrderEvent]:
    """The events of "Devolver toda la cuenta" on `doc` as a tablet writes them: one per part of
    the plan, one PIN (`signed` swaps what each proof signs, as a proof made for another one)."""
    how = whole_bill_plan(doc) if planned is None else planned
    assert how is not None
    out = []
    for k, part in enumerate(how.parts):
        data = p.DishRefundData(
            payment_id=UUID(part.payment_id),
            shift_id=OPEN.id,
            items=[p.RefundItem(line_id=UUID(i), qty=q) for i, q in how.items],
            amount=part.amount,
            tip=part.tip,
            cycle=doc.reopen_count,
            whole_bill_id=whole,
        ).model_dump(mode="json")
        ev = event(200 + 10 * n + k, "dish_refunded", t=t, device=device, by=CASHIER,
                   authorized_by=manager)  # fmt: skip
        ev = ev.model_copy(update={"data": data, "reason_code": "calidad"})
        proof = (
            None
            if manager is None
            else refund_authorization(manager, ev, doc.id, device_id=UUID(int=20 + device),
                                      **signed)
        )  # fmt: skip
        out.append(ev.model_copy(update={"authorization_proof": proof}))
    return out


def _merge(doc: p.Order) -> p.Order:
    merged = merge_order(None, doc, CHECKED).document
    assert merged is not None
    return merged


# --- the shared vectors -------------------------------------------------------------------------


def _plan_case(case: dict[str, Any]) -> Plan | None:
    lines = {
        k: LineFact(D(v["qty"]), v["net"], v["live"], v.get("free", 0))
        for k, v in case["lines"].items()
    }
    pays = {
        k: PaymentFact(v["amount"], v["tip"], v["reversed"]) for k, v in case["payments"].items()
    }
    asked = [
        Asked(r["id"], r["at_ms"], r["payment_id"], tuple((i, D(q)) for i, q in r["items"]),
              r["amount"], r["tip"], r.get("whole"))
        for r in case["refunds"]
    ]  # fmt: skip
    return plan(lines, pays, asked)


@pytest.mark.parametrize(
    "case", json.loads(VECTORS.read_text())["whole_bills"], ids=lambda c: c["name"]
)
def test_the_shared_whole_bill_vectors(case: dict[str, Any]) -> None:
    got = _plan_case(case)
    want = case["expected"]
    if want is None:
        assert got is None
        return
    assert got is not None
    assert [(i, q) for i, q in got.items] == [(i, D(q)) for i, q in want["items"]]
    assert [(x.payment_id, x.amount, x.tip) for x in got.parts] == [
        (x["payment_id"], x["amount"], x["tip"]) for x in want["parts"]
    ]


# --- round 57 -----------------------------------------------------------------------------------


def test_r57_the_whole_card_bill_goes_back_in_one_refund_with_its_tip() -> None:
    doc = _mesa1()
    how = whole_bill_plan(doc)
    assert how is not None
    assert how.items == ((str(CORONA), D(2)), (str(GRINGA), D(1)))
    assert [(x.amount, x.tip) for x in how.parts] == [(17500, 2625)]
    assert how.total == 20125  # "Tarjeta: devolver $201.25 en la terminal"
    stored = _merge(_with(doc, *_whole(doc)))
    assert not ({SyncFlag.sync_conflict, SyncFlag.identity_unverified} & set(stored.flags))
    assert SyncFlag.permission_missing not in stored.flags
    assert [r.over for r in standing_refunds(stored)] == [False]
    report = _corte([stored])
    assert (report.dish_refunds, report.dish_refund_tips) == (17500, 2625)
    assert report.expected_cash == _corte([doc]).expected_cash  # a card refund: the terminal
    # nothing is left to give back: not a dish, not the whole bill again
    assert whole_bill_plan(stored) is None
    assert refund_amount(stored, [(CORONA, D(1))]) is None


def test_a_dish_already_refunded_is_left_out() -> None:
    doc = _mesa1()
    one = _with(doc, _refund(1, doc, [(CORONA, "1")]))
    how = whole_bill_plan(one)
    assert how is not None
    assert how.items == ((str(CORONA), D(1)), (str(GRINGA), D(1)))
    assert [(x.amount, x.tip) for x in how.parts] == [(13000, 2625)]
    stored = _merge(_with(one, *_whole(one, t=70)))
    assert not refunds_off(stored)
    assert _corte([stored]).dish_refunds == 4500 + 13000
    assert whole_bill_plan(stored) is None


def test_a_bill_split_across_cash_and_card_gives_each_back_its_own() -> None:
    doc = _mesa1(split=True)
    how = whole_bill_plan(doc)
    assert how is not None
    cash, card = (str(x.id) for x in doc.payments)
    assert [(x.payment_id, x.amount, x.tip) for x in how.parts] == [
        (cash, 10000, 0), (card, 7500, 1125),
    ]  # fmt: skip
    events = _whole(doc)
    assert len(events) == 2 and len({e.data["whole_bill_id"] for e in events}) == 1
    stored = _merge(_with(doc, *events))
    assert not refunds_off(stored)
    assert SyncFlag.identity_unverified not in stored.flags
    report = _corte([stored])
    assert [(r.method, r.amount, r.tip) for r in report.dish_refund_items] == [
        (p.PaymentMethod.cash, 10000, 0), (p.PaymentMethod.card, 7500, 1125),
    ]  # fmt: skip
    assert report.expected_cash == _corte([doc]).expected_cash - 10000
    assert whole_bill_plan(stored) is None


@pytest.mark.parametrize("whole_first", [False, True], ids=["dish first", "whole bill first"])
def test_a_whole_bill_racing_a_dish_refund_never_gives_back_twice(whole_first: bool) -> None:
    """One tablet gives back a Corona, another (offline, the bill as it was) the whole bill. In
    any order of arrival both end the same: the later by `at` is over, the order is held for a
    manager, and nothing more is offered to give back."""
    doc = _mesa1()
    dish_t, whole_t = (70, 60) if whole_first else (60, 70)
    a = _with(doc, _refund(1, doc, [(CORONA, "1")], t=dish_t))
    b = _with(doc, *_whole(doc, t=whole_t, device=1))
    ctx = {a.events[-1].id: CHECKED, b.events[-1].id: replace(CHECKED, device_id=UUID(int=21))}
    ends = set()
    for first, second in permutations([a, b]):
        stored = merge_order(None, first, ctx[first.events[-1].id]).document
        merged = merge_order(stored, second, ctx[second.events[-1].id]).document
        assert merged is not None
        ends.add((tuple(sorted(f.value for f in merged.flags)),
                  tuple((str(r.event.id), r.computed, r.over) for r in standing_refunds(merged)),
                  whole_bill_plan(merged), refund_amount(merged, [(GRINGA, D(1))])))  # fmt: skip
    assert len(ends) == 1
    ((flags, rows, again, gringa),) = ends
    assert "sync_conflict" in flags
    assert [over for _, _, over in rows] == [False, True]
    # the whole bill first: it took every dish; the dish first: the payment has nothing left
    assert again is None
    assert gringa is None if whole_first else gringa == 8500


def test_two_parts_of_one_whole_bill_count_the_dishes_once() -> None:
    """The parts name the same dishes: a new refund finds them taken once, not twice."""
    doc = _mesa1(split=True)
    stored = _merge(_with(doc, *_whole(doc)))
    assert refund_amount(stored, [(CORONA, D(1))]) is None
    assert [r.computed for r in standing_refunds(stored)] == [17500, 17500]


# --- the manager's PIN, checked by the server ---------------------------------------------------


@pytest.mark.parametrize(
    "signed",
    [
        pytest.param({"whole_bill_id": None}, id="a proof for a refund of its own"),
        pytest.param({"whole_bill_id": uid(11, 2)}, id="a proof for another whole bill"),
        pytest.param({"amount": 100}, id="a smaller amount"),
    ],
)
def test_a_proof_made_for_something_else_does_not_check(signed: dict[str, Any]) -> None:
    doc = _mesa1(split=True)
    stored = _merge(_with(doc, *_whole(doc, **signed)))
    assert SyncFlag.identity_unverified in stored.flags
    marked = [e.unproven for e in stored.events if e.kind is p.OrderEventKind.dish_refunded]
    assert marked == [True, True]
    assert all(r.unverified for r in _corte([stored]).dish_refund_items)


@pytest.mark.parametrize("manager", [None, CASHIER], ids=["nobody", "a cashier"])
def test_a_whole_bill_nobody_with_pos_void_allowed_is_marked(manager: UUID | None) -> None:
    doc = _mesa1()
    stored = _merge(_with(doc, *_whole(doc, manager=manager)))
    assert SyncFlag.permission_missing in stored.flags
    assert all(r.unverified for r in _corte([stored]).dish_refund_items)
    # the money still left: the corte counts it
    assert _corte([stored]).dish_refunds == 17500


def test_parts_that_do_not_add_up_are_stored_and_flagged() -> None:
    doc = _mesa1(split=True)
    how = whole_bill_plan(doc)
    assert how is not None
    cash, card = how.parts
    short = Plan(items=how.items, parts=(cash, type(card)(card.payment_id, 7000, card.tip)))
    stored = _merge(_with(doc, *_whole(doc, planned=short)))
    assert SyncFlag.sync_conflict in stored.flags
    assert [r.over for r in standing_refunds(stored)] == [True, True]
    assert all(r.over for r in _corte([stored]).dish_refund_items)
