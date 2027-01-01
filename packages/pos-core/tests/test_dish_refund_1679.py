"""#1679 (proposed, recommended default "devolver-platillo"): a dish refunded on a closed bill.

Mesa 1 closed: 2 quesadillas and 2 Coca-Colas, a card payment and a cash one. The guest says one
Coca-Cola never came. "Devolver un platillo" adds one `dish_refunded` event with a manager's PIN:
the bill stays closed, its payments are never rewritten, and the money goes back on the payment's
own method. Fixed clocks: `at(seconds)`.
"""

import json
import tracemalloc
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
    PROOF_KEYS,
    STAFF,
    TABLE,
    WAITER,
    at,
    discount,
    edit,
    event,
    line,
    order,
    payment,
    pin_session,
    refund_authorization,
    uid,
)
from test_drawer_cash_tips_1632 import _corte as _corte_collects
from test_drawer_cash_tips_1632 import _to
from test_waiter_tips_1576 import CARD, OPEN, OTHER

from tamal_contracts import pos as p
from tamal_contracts.money import split_evenly
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.dish_refund import (
    Asked,
    LineFact,
    PaymentFact,
    refund_amount,
    refund_data,
    refunds_off,
    standing_refunds,
    tip_refunded_at,
    unit_share,
    work_out,
)
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.shifts import expected_cash_of
from tamal_pos_core.tip_payout import paid_then_reversed, tips_owed_of

VECTORS = Path(__file__).resolve().parents[2] / "api-contracts" / "vectors" / "dish_refund.json"
CHECKED = replace(
    CTX,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[
        pin_session(1, CASHIER, t=0),
        pin_session(2, MANAGER, t=0),
        pin_session(3, WAITER, t=0),
        pin_session(4, CASHIER, t=0, device_id=UUID(int=21)),
        pin_session(5, WAITER, t=0, device_id=UUID(int=21)),
    ],
)
"""The registers: the cashier, the manager and the waiter typed their PINs on them."""
FLOAT = 150000
COCA, QUESADILLA = uid(2, 1), uid(2, 2)


def _mesa1(*, split: bool = True, off: p.Discount | None = None) -> p.Order:
    """2 Coca-Colas at $30 and 2 quesadillas at $48: card $75 + $7.50 tip and cash $81 (or all
    on the card), closed."""
    lines = [line(1, 3000, "2", item=1), line(2, 4800, "2", item=2)]
    doc = order(lines, discount=off, table_id=TABLE, folio="D-0001")
    total = doc.totals.total
    pays = (
        [
            payment(1, 7500, tip=750, t=20, shift_id=OPEN.id),
            payment(2, total - 7500, method="cash", t=21, shift_id=OPEN.id),
        ]
        if split
        else [payment(1, total, tip=750, t=20, shift_id=OPEN.id)]
    )
    closing = event(1, "closed", t=22)
    return edit(
        doc, 22, payments=pays, status=p.OrderStatus.closed, closed_at=at(22), events=[closing]
    )


def _refund(
    n: int,
    doc: p.Order,
    items: list[tuple[UUID, str]],
    *,
    pay: int = 0,
    amount: int | None = None,
    tip: int = 0,
    t: float = 60,
    device: int = 0,
    manager: UUID | None = MANAGER,
    cycle: int | None = None,
) -> p.OrderEvent:
    """A refund of `items` on payment number `pay` of `doc`, the manager's PIN typed at `t`."""
    asked = [(line_id, D(qty)) for line_id, qty in items]
    worth = refund_amount(doc, asked) if amount is None else amount
    assert worth is not None
    data = p.DishRefundData(
        payment_id=doc.payments[pay].id,
        shift_id=OPEN.id,
        items=[p.RefundItem(line_id=line_id, qty=qty) for line_id, qty in asked],
        amount=worth,
        tip=tip,
        cycle=doc.reopen_count,
    ).model_dump(mode="json")
    ev = event(100 + n, "dish_refunded", t=t, device=device, by=CASHIER, authorized_by=manager)
    ev = ev.model_copy(update={"data": data, "reason_code": "no_llego"})
    # #1689: the proof signs the refund's money and dishes (`refund_authorization`)
    proof = (
        None
        if manager is None
        else refund_authorization(
            manager, ev, doc.id, device_id=UUID(int=20 + device),
            cycle=doc.reopen_count if cycle is None else cycle,
        )
    )  # fmt: skip
    return ev.model_copy(update={"authorization_proof": proof})


def _with(doc: p.Order, *refunds: p.OrderEvent) -> p.Order:
    return edit(doc, 61, events=[*doc.events, *refunds])


def _corte(orders: list[p.Order]) -> p.ShiftReport:
    shifts = [OPEN, OTHER]
    report = shift_report(OPEN, orders, [], location_name="Centro", names={}, shifts=shifts)
    assert report.expected_cash == expected_cash_of(OPEN, orders, [], shifts=shifts)
    return report


# --- the shared vectors -------------------------------------------------------------------------


def _case(case: dict[str, Any]) -> list[tuple[str, int, bool]]:
    lines = {
        k: LineFact(D(v["qty"]), v["net"], v["live"], v.get("free", 0), v.get("comped", False))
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
    return [(w.id, w.computed, w.over) for w in work_out(lines, pays, asked)]


@pytest.mark.parametrize("case", json.loads(VECTORS.read_text())["cases"], ids=lambda c: c["name"])
def test_the_shared_vectors(case: dict[str, Any]) -> None:
    want = [(e["id"], e["computed"], e["over"]) for e in case["expected"]]
    assert _case(case) == want
    # any order of arrival: the devices' lists in reverse give the same
    assert _case({**case, "refunds": list(reversed(case["refunds"]))}) == want


_READERS = json.loads(VECTORS.read_text())


def _reader_data(case: dict[str, Any]) -> dict[str, Any]:
    def merged(base: dict[str, Any], changes: dict[str, Any]) -> dict[str, Any]:
        out = {**base, **changes}
        return {k: v for k, v in out.items() if v is not None}

    data = merged(_READERS["readers_base"], case["set"])
    if "items_set" in case:
        data["items"] = [merged(data["items"][0], case["items_set"]), *data["items"][1:]]
    return data | dict.fromkeys(case.get("null", []))


@pytest.mark.parametrize("case", _READERS["readers"], ids=lambda c: c["name"])
def test_the_server_reads_the_refund_data_the_tablet_reads(case: dict[str, Any]) -> None:
    """Skeptic review round 1: the shared reader vectors (`readers` of dish_refund.json)."""
    ev = event(150, "dish_refunded", t=60, by=CASHIER).model_copy(
        update={"data": _reader_data(case)}
    )
    assert (refund_data(ev) is not None) is case["reads"]


# --- the amount ---------------------------------------------------------------------------------


def test_the_refund_is_the_dish_with_its_iva_less_its_share_of_the_discount() -> None:
    doc = _mesa1(off=discount("10"))
    coca = next(x for x in doc.lines if x.id == COCA)
    # $60 of Coca-Cola less its 10% share ($6), IVA inside: $54 for two, $27 for one
    assert (coca.amounts.gross, coca.amounts.net) == (6000, 5400)
    assert refund_amount(doc, [(COCA, D(1))]) == 2700
    assert refund_amount(doc, [(COCA, D(1)), (QUESADILLA, D(1))]) == 2700 + 4320


def test_the_leftover_centavo_goes_to_the_first_unit_and_the_units_add_up_to_the_line() -> None:
    doc = _mesa1(off=discount("15"))
    net = next(x for x in doc.lines if x.id == COCA).amounts.net
    assert net == 5100 and refund_amount(doc, [(COCA, D(1))]) == split_evenly(net, 2)[0] == 2550
    three = order([line(3, 1111, "3")], discount=discount("15"))
    # $33.33 less 15% ($5.00): $28.33, so the units are $9.45, $9.44 and $9.44
    assert three.lines[0].amounts.net == 2833
    first = refund_amount(three, [(uid(2, 3), D(1))])
    assert first == 945
    paid = edit(three, 20, payments=[payment(1, 2833, method="cash", t=20, shift_id=OPEN.id)])
    one = _refund(1, paid, [(uid(2, 3), "1")])
    rest = refund_amount(_with(paid, one), [(uid(2, 3), D(2))])
    assert rest == 1888 and first + rest == 2833


def test_a_unit_of_a_huge_line_is_worked_out_without_a_list_of_its_units() -> None:
    """Skeptic and security review round 1: a pushed line of 10 million units (the contract
    allows 12 digits) must not build a list per unit on the server; the shares still equal an
    even split (the first units take the leftover centavos)."""
    n = 10_000_000
    huge = LineFact(D(n), 3 * n + 2, True)
    tracemalloc.start()
    try:
        worth = [unit_share(huge, D(done), D(1)) for done in (0, 1, 2)]
        rest = unit_share(huge, D(3), D(n - 3))
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert worth == [4, 4, 3] and rest == 3 * (n - 3)
    assert peak < 1_000_000  # bytes: no list of n units
    # the same as an even split, on lines small enough to list
    for net, qty in ((1000, 3), (2833, 3), (7, 5), (0, 4), (5401, 2)):
        parts = split_evenly(net, qty)
        small = LineFact(D(qty), net, True)
        for done in range(qty):
            for take in range(1, qty - done + 1):
                assert unit_share(small, D(done), D(take)) == sum(parts[done : done + take])


def test_more_of_a_dish_than_is_left_or_a_part_of_a_unit_is_not_offered() -> None:
    doc = _mesa1()
    assert refund_amount(doc, [(COCA, D(3))]) is None
    assert refund_amount(doc, [(COCA, D("0.5"))]) is None
    assert refund_amount(doc, [(uid(2, 99), D(1))]) is None


# --- card, cash, a split payment ----------------------------------------------------------------


def test_a_card_refund_is_listed_and_leaves_the_drawer_alone() -> None:
    doc = _mesa1()
    refunded = _with(doc, _refund(1, doc, [(COCA, "1")], pay=0))
    report, before = _corte([refunded]), _corte([doc])
    assert refunded.status is p.OrderStatus.closed and refunded.payments == doc.payments
    assert report.dish_refunds == 3000 and report.dish_refund_tips == 0
    (row,) = report.dish_refund_items
    assert (row.method, row.amount, row.authorized_by, row.over) == (
        p.PaymentMethod.card, 3000, MANAGER, False,
    )  # fmt: skip
    assert report.expected_cash == before.expected_cash
    assert report.net_sales == before.net_sales  # the sale stays where it was


def test_a_cash_refund_comes_out_of_the_drawer() -> None:
    doc = _mesa1()
    refunded = _with(doc, _refund(1, doc, [(COCA, "1")], pay=1))
    report = _corte([refunded])
    assert report.dish_refund_items[0].method is p.PaymentMethod.cash
    assert report.expected_cash == _corte([doc]).expected_cash - 3000


def test_a_split_bill_refunds_from_the_payment_picked() -> None:
    doc = _mesa1()
    both = _with(
        doc,
        _refund(1, doc, [(COCA, "1")], pay=0),
        _refund(2, doc, [(QUESADILLA, "1")], pay=1, t=70),
    )
    report = _corte([both])
    assert [(r.method, r.amount) for r in report.dish_refund_items] == [
        (p.PaymentMethod.card, 3000), (p.PaymentMethod.cash, 4800),
    ]  # fmt: skip
    assert report.dish_refunds == 7800
    assert report.expected_cash == _corte([doc]).expected_cash - 4800
    assert not refunds_off(both)


def test_a_refund_after_the_drawer_closed_counts_in_the_register_s_next_drawer() -> None:
    doc = _mesa1()
    closed = OPEN.model_copy(
        update={
            "close": p.ShiftClose(
                at=at(50), by=CASHIER, counted_cash=0, expected_cash=0, difference=0
            ),
            "status": p.ShiftStatus.closed,
        }
    )
    nxt = OPEN.model_copy(update={"id": uid(8, 7), "opened_at": at(55)})
    refunded = _with(doc, _refund(1, doc, [(COCA, "1")], pay=1, t=60))
    shifts = [closed, nxt, OTHER]
    later = shift_report(nxt, [refunded], [], location_name="Centro", names={}, shifts=shifts)
    earlier = shift_report(closed, [refunded], [], location_name="Centro", names={}, shifts=shifts)
    assert later.dish_refunds == 3000 and earlier.dish_refunds == 0


# --- the tip ------------------------------------------------------------------------------------


def test_the_tip_stays_unless_the_cashier_gives_it_back_too() -> None:
    line_id = CARD.lines[0].id
    kept = _with(CARD, _refund(1, CARD, [(line_id, "1")]))
    assert tip_refunded_at(kept, CARD.payments[0].id) is None
    assert tips_owed_of(kept.payments, [kept], []) == tips_owed_of(CARD.payments, [CARD], []) > 0
    back = _with(CARD, _refund(1, CARD, [(line_id, "1")], tip=3683))
    assert tip_refunded_at(back, CARD.payments[0].id) == at(60)
    assert tips_owed_of(back.payments, [back], []) == 0  # given to the guest, owed to nobody
    assert _corte_collects([back], []).dish_refund_tips == 3683


def test_a_part_of_the_tip_is_over_and_leaves_the_tip_owed_to_its_waiter() -> None:
    """Security review round 1: a 1-centavo tip refund is flagged, never the whole tip erased."""
    part = _with(CARD, _refund(1, CARD, [(CARD.lines[0].id, "1")], tip=1))
    assert refunds_off(part)
    assert tip_refunded_at(part, CARD.payments[0].id) is None
    assert tips_owed_of(part.payments, [part], []) == tips_owed_of(CARD.payments, [CARD], []) > 0


def test_a_tip_already_paid_out_stays_paid_and_the_corte_lists_it_for_the_manager() -> None:
    payout = _to(WAITER, [CARD.payments[0].id], amount=3683, t=40)
    back = _with(CARD, _refund(1, CARD, [(CARD.lines[0].id, "1")], tip=3683, t=60))
    report = _corte_collects([back], [payout])
    assert report.tips_paid_reversed == 3683
    assert report.tips_paid_reversed_items[0].reversed_at == at(60)
    assert report.tips_owed_to_waiters == 0 and report.tips_paid_to_waiters == 3683
    # the dish alone gives back no tip: nothing is listed
    dish_only = _with(CARD, _refund(1, CARD, [(CARD.lines[0].id, "1")]))
    assert paid_then_reversed(dish_only.payments, [dish_only], [payout]) == []


# --- stored and flagged, never refused ----------------------------------------------------------


def _merge(doc: p.Order, ctx: Any = CHECKED) -> p.Order:
    merged = merge_order(None, doc, ctx).document
    assert merged is not None
    return merged


def test_a_refund_of_more_than_is_left_on_the_payment_is_stored_and_flagged() -> None:
    doc = _mesa1()
    honest = _merge(_with(doc, _refund(1, doc, [(COCA, "1")])))
    assert SyncFlag.sync_conflict not in honest.flags
    assert SyncFlag.permission_missing not in honest.flags
    assert SyncFlag.identity_unverified not in honest.flags
    over = _with(doc, _refund(1, doc, [(COCA, "2"), (QUESADILLA, "1")], pay=0))  # $108 of $82.50
    stored = _merge(over)
    assert SyncFlag.sync_conflict in stored.flags
    assert [e.kind for e in stored.events].count(p.OrderEventKind.dish_refunded) == 1
    assert _corte([stored]).dish_refund_items[0].over
    wrong = _merge(_with(doc, _refund(1, doc, [(COCA, "1")], amount=5000)))
    assert SyncFlag.sync_conflict in wrong.flags


def test_the_manager_s_pin_is_checked_by_the_server() -> None:
    doc = _mesa1()
    # no manager at all
    alone = _merge(_with(doc, _refund(1, doc, [(COCA, "1")], manager=None)))
    assert SyncFlag.permission_missing in alone.flags
    # a cashier's own PIN: she may not void
    own = _merge(_with(doc, _refund(1, doc, [(COCA, "1")], manager=CASHIER)))
    assert SyncFlag.permission_missing in own.flags
    # a proof made for another cycle (a replayed approval) does not check
    replay = _merge(_with(doc, _refund(1, doc, [(COCA, "1")], cycle=3)))
    assert SyncFlag.identity_unverified in replay.flags
    assert next(e for e in replay.events if e.kind is p.OrderEventKind.dish_refunded).unproven


def test_two_devices_in_any_order_end_the_same() -> None:
    doc = _mesa1()
    # the register gives back both Coca-Colas on the card; a phone, not knowing, one in cash
    a = _with(doc, _refund(1, doc, [(COCA, "2")], pay=0, t=60))
    b = _with(doc, _refund(1, doc, [(COCA, "1")], pay=1, t=65, device=1))
    ctx = {a.events[-1].id: CHECKED, b.events[-1].id: replace(CHECKED, device_id=UUID(int=21))}
    ends = set()
    for first, second in permutations([a, b]):
        stored = merge_order(None, first, ctx[first.events[-1].id]).document
        merged = merge_order(stored, second, ctx[second.events[-1].id]).document
        assert merged is not None
        ends.add((tuple(sorted(f.value for f in merged.flags)),
                  tuple((r.event.id, r.computed, r.over) for r in standing_refunds(merged)),
                  _corte([merged]).expected_cash))  # fmt: skip
    assert len(ends) == 1
    ((flags, rows, _cash),) = ends
    # one Coca-Cola was left: the second refund of it is over, for a manager
    assert [over for _, _, over in rows] == [False, True]
    assert "sync_conflict" in flags
