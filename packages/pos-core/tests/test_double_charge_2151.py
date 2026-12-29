"""TM-2151 (proposed, recommended default (waiter loop r130)): two tablets charge the same bill
seconds apart. The server stores both payments and flags the order `sync_conflict`, in either
order of arrival, and names the later payment as the extra one (`double_charges`), so the tablet
that took it can take it back with "Deshacer mi cobro" and a manager sees it until then. The undo
is the charger's own (#1287: a reversal by id with the reason `undo_charge` and a `reopened` event
of the same instant, never a rewrite); with the bill closed again it leaves nothing to look at.

Shared cases: `packages/api-contracts/vectors/double_charge.json` (the tablet reads them too).
"""

import json
from dataclasses import replace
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
    at,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    uid,
    with_payment,
)

from tamal_contracts import pos as p
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.double_charge import double_charges

VECTORS = json.loads(
    (Path(__file__).parents[2] / "api-contracts" / "vectors" / "double_charge.json").read_text(
        encoding="utf-8"
    )
)
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
WHO = {"cashier": CASHIER, "manager": MANAGER}
BILL = 13000  # Gringa de pastor and a Corona, $130.00


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_the_server_and_the_tablet_name_the_same_extra_payments(case: dict[str, Any]) -> None:
    payments = []
    for n, spec in enumerate(case["payments"], 1):
        paid = payment(n, spec["amount"], t=spec["t"], tip=spec["tip"], method="cash")
        paid = paid.model_copy(update={"created_by": WHO[spec["by"]]})
        if spec["reversed"]:
            paid = paid.model_copy(update={"reversal": reversal(spec["t"] + 3)})
        payments.append(paid)
    bill = order([line(1, case["total"])], payments=payments)
    assert bill.checks[0].totals.total == case["total"]
    found = double_charges(bill)
    assert [(payments.index(next(x for x in payments if x.id == each.payment_id)),
             payments.index(next(x for x in payments if x.id == each.first_payment_id)))
            for each in found] == [tuple(pair) for pair in case["expect"]]  # fmt: skip
    for each in found:
        extra = next(x for x in payments if x.id == each.payment_id)
        assert (each.amount, each.tip, each.by) == (extra.amount, extra.tip, extra.created_by)


def _base() -> p.Order:
    return order([line(1, BILL).model_copy(update={"sent_at": at(1)})])


def _charged(base: p.Order, t: float, *, device: int, by: UUID) -> p.Order:
    """Tablet `device` charges the whole bill in cash at second `t` and closes it."""
    paid = payment(1, BILL, t=t, device=device, method="cash").model_copy(update={"created_by": by})
    return edit(
        base,
        t,
        payments=[paid],
        status=p.OrderStatus.closed,
        closed_at=at(t),
        events=[event(1, "closed", t=t, device=device, by=by)],
    )


def _undone(charged: p.Order, t: float, *, device: int, by: UUID) -> p.Order:
    """ "Deshacer mi cobro" at second `t`: the charger's own undo (#1287) of the payment by id, then
    the bill, still paid by the other tablet, closed again a second later."""
    paid = charged.payments[0].id
    back = reversal(t, by=by).model_copy(update={"reason_code": "undo_charge"})
    reopened = event(2, "reopened", t=t, device=device, by=by, cycle=1).model_copy(
        update={"reason_code": "undo_charge", "data": {"cycle": 1, "payment_id": str(paid)}}
    )
    reopened_doc = edit(
        charged,
        t,
        payments=with_payment(charged, paid, reversal=back),
        status=p.OrderStatus.open,
        reopen_count=1,
        events=[*charged.events, reopened],
    )
    return edit(
        reopened_doc,
        t + 1,
        status=p.OrderStatus.closed,
        events=[*reopened_doc.events, event(3, "closed", t=t + 1, device=device, by=by)],
    )


def _stored(*arrival: p.Order) -> tuple[p.Order, list[SyncFlag]]:
    held: p.Order | None = None
    flags: list[SyncFlag] = []
    for pushed in arrival:
        merged = merge_order(held, pushed, KNOWS)
        # stored as it happened, never refused
        assert merged.result.outcome in (
            PushOutcome.applied,
            PushOutcome.merged,
            PushOutcome.unchanged,
        )
        held, flags = merged.document, merged.result.flags
    assert held is not None
    return held, flags


def test_two_tablets_charging_the_same_bill_mean_one_flagged_overpay_in_either_order() -> None:
    base = _base()
    first = _charged(base, 10, device=1, by=CASHIER)
    second = _charged(base, 12, device=2, by=MANAGER)
    ends = [_stored(base, *arrival) for arrival in permutations((first, second))]
    for stored, flags in ends:
        assert (stored.totals.total, stored.totals.paid, stored.totals.due) == (
            BILL,
            2 * BILL,
            -BILL,
        )
        assert SyncFlag.sync_conflict in flags
        [extra] = double_charges(stored)
        assert extra.payment_id == second.payments[0].id
        assert (extra.amount, extra.by, extra.at) == (BILL, MANAGER, at(12))
        assert (extra.first_payment_id, extra.first_by, extra.first_at) == (
            first.payments[0].id,
            CASHIER,
            at(10),
        )
    (a, _), (b, _) = ends
    assert double_charges(a) == double_charges(b)


@pytest.mark.parametrize(
    ("first_by", "second_by"),
    # A cashier holds neither `pos.void` nor `pos.reopen`: only the no-PIN undo exempts her.
    [(MANAGER, CASHIER), (CASHIER, MANAGER)],
    ids=["a cashier undoes", "a manager undoes"],
)
def test_the_extra_payment_taken_back_by_id_clears_the_flag_in_any_order(
    first_by: UUID, second_by: UUID
) -> None:
    assert {Permission.pos_void, Permission.pos_reopen}.isdisjoint(STAFF[CASHIER])
    base = _base()
    first = _charged(base, 10, device=1, by=first_by)
    second = _charged(base, 12, device=2, by=second_by)
    undone = _undone(second, 15, device=2, by=second_by)
    for arrival in permutations((first, second, undone)):
        stored, flags = _stored(base, *arrival)
        assert flags == [], arrival
        assert double_charges(stored) == []
        assert stored.status is p.OrderStatus.closed
        assert (stored.totals.paid, stored.totals.due) == (BILL, 0)
        # the extra payment is still there, reversed: nothing was deleted or rewritten
        kept = {x.id: x for x in stored.payments}
        assert kept[first.payments[0].id].reversal is None
        back = kept[second.payments[0].id].reversal
        assert back is not None and back.reason_code == "undo_charge"


def test_an_undo_by_someone_else_than_the_charger_keeps_the_manager_rule() -> None:
    """Only the person who took the extra payment undoes it with no PIN; anybody else keeps the
    old rule (stored, flagged `permission_missing` for a person, never refused)."""
    base = _base()
    first = _charged(base, 10, device=1, by=CASHIER)
    second = _charged(base, 12, device=2, by=MANAGER)
    undone = _undone(second, 15, device=2, by=CASHIER)
    _, flags = _stored(base, first, second, undone)
    assert SyncFlag.permission_missing in flags


def test_a_payment_of_another_check_is_never_extra() -> None:
    base = _base()
    elsewhere = payment(1, BILL, t=12, device=2, method="cash").model_copy(
        update={"check_id": uid(1, 9)}
    )
    bill = edit(
        base, 12, payments=[_charged(base, 10, device=1, by=CASHIER).payments[0], elsewhere]
    )
    assert double_charges(bill) == []
