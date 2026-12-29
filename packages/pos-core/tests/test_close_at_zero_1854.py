"""#1854 (proposed, recommended default "cerrar-en-cero", waiter loop r58): a bill its discounts
or courtesies leave at $0.00 closes with one tap, "Cerrar cuenta · $0.00", and no payment.

The tablet offers it by the same rule the server knows (`closes_at_zero`, shared vectors
`packages/api-contracts/vectors/close_at_zero.json`, read here and by
`apps/app/src/local/closeAtZero.vectors.test.ts`). The close's `closed` event names the dishes it
saw (`data.line_ids`); its person needs `pos.pay`, like a payment's. The server stores the closed
bill like a paid one (the corte counts its discount, never a void or waste), and a dish another
tablet added that no $0.00 close saw is kept and flagged `sync_conflict` in any order of arrival.
"""

import json
from dataclasses import replace
from decimal import Decimal as D
from itertools import permutations
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    priced,
    reversal,
    shift,
    uid,
    void,
)

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.undo_charge import undo_charge_of
from tamal_pos_core.zero_close import closes_at_zero, missed_by_zero_close

VECTORS = json.loads(
    (Path(__file__).parents[2] / "api-contracts" / "vectors" / "close_at_zero.json").read_text(
        encoding="utf-8"
    )
)
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)


def _discount(spec: str | None, t: float = 1) -> p.Discount | None:
    if spec is None:
        return None
    if spec == "courtesy":
        return p.Discount(
            kind=p.DiscountKind.courtesy, reason_code="staff_meal", at=at(t), by=MANAGER
        )
    kind, value = spec.split(":")
    if kind == "percent":
        return p.Discount(
            kind=p.DiscountKind.percent,
            percent=D(value),
            reason_code="staff_meal",
            at=at(t),
            by=MANAGER,
        )
    return p.Discount(
        kind=p.DiscountKind.amount,
        amount=int(value),
        reason_code="staff_meal",
        at=at(t),
        by=MANAGER,
    )


def _bill(case: dict[str, Any], status: str = "open") -> p.Order:
    """The case's bill: its dishes sent at second 1, its discounts, its payments."""
    lines = []
    for n, spec in enumerate(case["lines"], 1):
        one = line(n, spec["price"], spec["qty"]).model_copy(
            update={
                "sent_at": at(1),
                "discount": _discount(spec["discount"]),
                "void": void(2, by=MANAGER) if spec["void"] else None,
            }
        )
        lines.append(one)
    payments = []
    for n, spec in enumerate(case.get("payments", []), 1):
        paid = payment(n, spec["amount"], t=3)
        payments.append(
            paid.model_copy(update={"reversal": reversal(4)}) if spec["reversed"] else paid
        )
    bill = order(lines, payments=payments, discount=_discount(case["order_discount"]))
    if status == "closed":
        return _closed(bill, 9, device=0, seen=[x.id for x in bill.lines if x.void is None])
    return bill


def _closed(
    bill: p.Order, t: float, *, device: int, seen: list[UUID], by: UUID = CASHIER
) -> p.Order:
    """ "Cerrar cuenta · $0.00" on `device` at second `t`: closed, with a `closed` event naming
    the dishes it saw."""
    closing = event(80 + device, "closed", t=t, device=device, by=by).model_copy(
        update={"data": {"line_ids": [str(x) for x in seen]}}
    )
    return edit(
        bill,
        t,
        status=p.OrderStatus.closed,
        closed_at=at(t),
        events=[*bill.events, closing],
    )


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_the_tablet_and_the_server_offer_the_close_at_zero_on_the_same_bills(
    case: dict[str, Any],
) -> None:
    bill = _bill(case, case["status"])
    assert bill.totals.total == case["expect"]["total"]
    assert bill.totals.due == case["expect"]["due"]
    assert closes_at_zero(bill) is case["expect"]["closes_at_zero"]


def _stored(arrival: tuple[p.Order, ...], ctx: Any = KNOWS) -> p.Order:
    held: p.Order | None = None
    for pushed in arrival:
        merged = merge_order(held, pushed, ctx)
        # stored as it happened, never refused
        assert merged.result.outcome in (PushOutcome.applied, PushOutcome.merged)
        held = merged.document
    assert held is not None
    return held


def test_a_staff_meal_closed_at_zero_is_stored_closed_with_nothing_to_look_at() -> None:
    staff_meal = _bill(VECTORS["cases"][0])
    closed = _closed(staff_meal, 10, device=1, seen=[x.id for x in staff_meal.lines])
    stored = _stored((staff_meal, closed))
    assert stored.status is p.OrderStatus.closed and stored.closed_at == at(10)
    assert stored.totals.total == 0 and stored.totals.discount == 34000 and not stored.payments
    assert stored.flags == []
    assert not missed_by_zero_close(stored)


def test_the_person_who_closes_at_zero_needs_pos_pay_like_a_payment() -> None:
    staff_meal = _bill(VECTORS["cases"][0])
    seen = [x.id for x in staff_meal.lines]
    for who, flagged in ((CASHIER, False), (MANAGER, False), (WAITER, True)):
        stored = _stored((_closed(staff_meal, 10, device=1, seen=seen, by=who),))
        assert (SyncFlag.permission_missing in stored.flags) is flagged, who
        # stored closed either way: the server never refuses what happened
        assert stored.status is p.OrderStatus.closed
    # a location whose waiters collect gives them `pos.pay` (#1250): then a waiter may
    pays = ROLE_PERMISSIONS[Role.waiter] | {Permission.pos_pay}
    collecting = replace(KNOWS, staff={**STAFF, WAITER: pays})
    stored = _stored((_closed(staff_meal, 10, device=1, seen=seen, by=WAITER),), collecting)
    assert SyncFlag.permission_missing not in stored.flags


def test_a_close_with_no_payment_that_names_no_dish_is_for_a_person() -> None:
    """An older or broken tablet that closes a $0.00 bill without naming what it saw: stored
    closed, and a person looks (the server cannot tell what that close covered)."""
    staff_meal = _bill(VECTORS["cases"][0])
    plain = edit(
        staff_meal,
        10,
        status=p.OrderStatus.closed,
        closed_at=at(10),
        events=[event(80, "closed", t=10, by=CASHIER)],
    )
    stored = _stored((plain,))
    assert stored.status is p.OrderStatus.closed
    assert SyncFlag.sync_conflict in stored.flags


@pytest.mark.parametrize("case", VECTORS["races"], ids=lambda c: c["name"])
def test_a_close_at_zero_racing_another_tablet_ends_the_same_in_any_order(
    case: dict[str, Any],
) -> None:
    base = _bill(case)
    seen = [x.id for x in base.lines]
    first = _closed(base, 10, device=1, seen=seen)
    adds = case["adds"]
    if adds is None:
        second = _closed(base, 12, device=2, seen=seen)
    else:
        dish = line(adds["n"], adds["price"], t=11, device=2).model_copy(update={"sent_at": at(11)})
        second = priced(edit(base, 11).model_copy(update={"lines": [*base.lines, dish]}))
    ends = [_stored((base, *arrival)) for arrival in permutations((first, second))]
    a, b = ends
    assert a.model_dump(exclude={"updated_at"}) == b.model_dump(exclude={"updated_at"})
    expect = case["expect"]
    assert a.status is p.OrderStatus.closed and a.closed_at == at(10)
    assert len([x for x in a.lines if x.void is None]) == expect["lines"]  # nothing lost
    assert a.totals.total == expect["total"] and a.totals.due == expect["due"]
    assert (SyncFlag.sync_conflict in a.flags) is expect["conflict"]
    assert SyncFlag.permission_missing not in a.flags


def test_the_corte_counts_a_staff_meal_closed_at_zero_as_its_discount_never_as_waste() -> None:
    staff_meal = _bill(VECTORS["cases"][0])
    stored = _stored(
        (staff_meal, _closed(staff_meal, 10, device=0, seen=[x.id for x in staff_meal.lines]))
    )
    of = shift(1)
    report = shift_report(of, [stored], [], location_name="Centro", names={}, shifts=[of])
    assert report.orders_closed == 1 and report.orders_cancelled == 0
    assert report.net_sales == 0 and report.tax == 0
    assert report.discounts == 34000
    assert report.voids_count == 0 and report.voids_amount == 0 and report.void_items == []
    assert report.courtesies == 0 and report.by_method == []


def test_the_corte_lists_each_courtesy_of_a_bill_closed_at_zero_with_its_reason() -> None:
    courtesies = _bill(VECTORS["cases"][1])
    stored = _stored(
        (courtesies, _closed(courtesies, 10, device=0, seen=[x.id for x in courtesies.lines]))
    )
    of = shift(1)
    report = shift_report(of, [stored], [], location_name="Centro", names={}, shifts=[of])
    assert report.orders_closed == 1 and report.net_sales == 0
    assert report.courtesies == 8500 + 9000
    assert {item.reason_code for item in report.courtesy_items} == {"staff_meal"}
    assert report.voids_count == 0 and report.void_items == []


def test_the_closed_event_names_dishes_by_canonical_id_only_and_junk_names_nothing() -> None:
    staff_meal = _bill(VECTORS["cases"][0])
    dish = staff_meal.lines[0].id
    spellings = (
        (str(dish), False),
        (str(dish).upper(), True),
        (dish.hex, True),
        ("not-an-id", True),
    )
    for spelled, missed in spellings:
        closing = event(80, "closed", t=10, by=CASHIER).model_copy(
            update={"data": {"line_ids": [spelled, 7]}}
        )
        closed = edit(
            staff_meal, 10, status=p.OrderStatus.closed, closed_at=at(10), events=[closing]
        )
        assert missed_by_zero_close(closed) is missed, spelled
    assert uid(2, 1) == dish


def test_a_second_close_at_zero_naming_a_later_dish_is_for_a_person() -> None:
    """Security review round 1: a dish added after a $0.00 close, then named by a second close
    with no reopening between them (a tampered tablet): two different lists, one closing."""
    staff_meal = _bill(VECTORS["cases"][0])
    first = _closed(staff_meal, 10, device=1, seen=[x.id for x in staff_meal.lines])
    dish = line(2, 4500, t=11, device=1).model_copy(update={"sent_at": at(11)})
    later = priced(first.model_copy(update={"lines": [*first.lines, dish]}))
    # its own event (another id), naming both dishes
    again = _closed(later, 12, device=2, seen=[x.id for x in later.lines])
    assert len([e for e in again.events if e.kind is p.OrderEventKind.closed]) == 2
    for arrival in permutations((staff_meal, first, again)):
        held: p.Order | None = None
        for pushed in arrival:  # an older copy after a newer one changes nothing
            held = merge_order(held, pushed, KNOWS).document
        stored = held
        assert stored is not None
        assert stored.totals.total == 0 and len(stored.lines) == 2
        assert SyncFlag.sync_conflict in stored.flags
    # a reopening between them makes the second close a closing of its own: nothing to look at
    reopened = event(90, "reopened", t=11, by=MANAGER, authorized_by=MANAGER, cycle=1)
    honest = _closed(
        priced(later.model_copy(update={"events": [*later.events, reopened], "reopen_count": 1})),
        12,
        device=2,
        seen=[x.id for x in later.lines],
    )
    assert not missed_by_zero_close(honest)


def _later_dish_closed_again(
    reopenings: list[p.OrderEvent], *, other: tuple[p.OrderEvent, ...] = (), **more: Any
) -> p.Order:
    """A staff meal closed at $0.00 naming its one dish at second 10; then a dish added at 11,
    the `reopenings`, the `other` events (and `more`), and a second $0.00 close at 16 naming
    both dishes."""
    staff_meal = _bill(VECTORS["cases"][0])
    first = _closed(staff_meal, 10, device=1, seen=[x.id for x in staff_meal.lines])
    dish = line(2, 4500, t=11, device=1).model_copy(update={"sent_at": at(11)})
    later = edit(first, 11, lines=[*first.lines, dish])
    reopened = edit(
        later,
        15,
        events=[*later.events, *other, *reopenings],
        reopen_count=len(reopenings),
        **more,
    )
    return _closed(reopened, 16, device=2, seen=[x.id for x in reopened.lines])


def test_a_deshacer_cobro_reopening_never_lets_a_second_close_name_a_later_dish() -> None:
    """Security review round 2: a 1-centavo cash charge closing the bill and its "Deshacer cobro"
    (a reversal and a `reopened` event of the same instant, no PIN) must not count as the
    reopening that lets a second $0.00 close name a dish added after the first."""
    charge = payment(1, 1, t=12, method="cash", device=1)
    plain_close = event(83, "closed", t=12, by=CASHIER)
    back = reversal(15, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    undo = event(84, "reopened", t=15, by=CASHIER, cycle=1).model_copy(
        update={"reason_code": "undo_charge", "data": {"cycle": 1, "payment_id": str(charge.id)}}
    )
    tampered = _later_dish_closed_again(
        [undo], other=(plain_close,), payments=[charge.model_copy(update={"reversal": back})]
    )
    assert undo.id in undo_charge_of(tampered).events  # it reads as the charger's undo
    assert tampered.status is p.OrderStatus.closed and tampered.totals.due == 0
    assert missed_by_zero_close(tampered)


def test_one_reopening_sent_by_two_tablets_counts_once() -> None:
    """Skeptic review round 2: the same cycle's reopening from two tablets is one reopening."""
    twice = [
        event(85, "reopened", t=13, by=MANAGER, authorized_by=MANAGER, cycle=1, device=d)
        for d in (1, 2)
    ]
    # the two closes name different dishes and there is one reopening: nothing more to look at
    assert not missed_by_zero_close(_later_dish_closed_again(twice[:1]))
    # three different lists, one cycle reopened (twice over): a person looks
    again = _later_dish_closed_again(twice)
    third = _closed(again, 17, device=3, seen=[again.lines[-1].id])  # only the later dish
    assert missed_by_zero_close(third)


@pytest.mark.parametrize("cycle", [[1], {"n": 1}, "1", 1.5, True, None])
def test_a_reopening_with_a_cycle_that_is_no_number_never_breaks_the_merge(cycle: Any) -> None:
    """A tablet's `data.cycle` may be any JSON: read as no cycle (the event counts by its own id),
    never a crash of the push."""
    odd = event(86, "reopened", t=13, by=MANAGER, authorized_by=MANAGER, device=1)
    odd = odd.model_copy(update={"data": {"cycle": cycle}})
    document = _later_dish_closed_again([odd])
    assert not missed_by_zero_close(document)
    stored = merge_order(None, document, KNOWS).document
    assert stored is not None and stored.status is p.OrderStatus.closed
