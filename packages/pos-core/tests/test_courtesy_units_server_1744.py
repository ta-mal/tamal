"""#1744 (proposed, recommended default "cortesia-por-plato", waiter loop r35): a courtesy on
some of a line's units, on the server.

Ana comps 1 of 2 Gringas (`Discount.qty` 1) and Marisol allows it with her PIN. The server checks
the permission and the proof like any courtesy's (the proof signs how many): a proof for 1 is no
proof for both, and a waiter's own courtesy is `permission_missing`. Stored and flagged, never
refused. Two devices end the same in any order. The corte counts it as a courtesy of one unit.
"""

from dataclasses import replace
from decimal import Decimal
from itertools import permutations

from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    line,
    order,
    pin_session,
    shift,
    with_line,
)
from test_shift_report import NAMES, _closed, _pay, _percent, _report

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.dish_refund import LineFact, refund_amount, unit_share

CHECKED = replace(
    CTX,
    device_id=DEVICE0,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)],
)
GRINGAS = line(1, 8500, "2").model_copy(update={"sent_at": at(1)})
BEER = line(2, 4500)


def _comp(qty: int | None, *, by: object = WAITER, t: float = 10) -> p.Discount:
    return p.Discount(
        kind=p.DiscountKind.courtesy,
        qty=qty,
        reason_code="queja",
        at=at(t),
        by=by,  # type: ignore[arg-type]
        authorized_by=MANAGER if by == WAITER else None,
    )


def _proven(thing: p.Discount, allowed: p.Discount | None = None) -> p.Discount:
    proof = authorization(MANAGER, "line_discount", GRINGAS.id, t=10, allowed=allowed or thing)
    return thing.model_copy(update={"authorization_proof": proof})


def _pushed(thing: p.Discount) -> tuple[list[SyncFlag], p.Order]:
    doc = order([GRINGAS.model_copy(update={"discount": thing}), BEER])
    merged = merge_order(None, doc, CHECKED)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged.result.flags, merged.document


def test_one_of_two_with_the_managers_pin_is_stored_clean_and_costs_one_unit() -> None:
    flags, stored = _pushed(_proven(_comp(1)))
    assert flags == []
    assert stored.lines[0].discount is not None and stored.lines[0].discount.qty == 1
    assert stored.totals.total == 13000


def test_a_proof_for_one_unit_does_not_allow_both() -> None:
    both = _proven(_comp(None), allowed=_comp(1))
    flags, stored = _pushed(both)
    assert flags == [SyncFlag.identity_unverified]
    assert stored.totals.total == 4500  # stored as it came, never refused


def test_a_proof_for_both_does_not_allow_one_and_back() -> None:
    assert _pushed(_proven(_comp(1), allowed=_comp(2)))[0] == [SyncFlag.identity_unverified]


def test_a_waiter_comping_one_unit_on_her_own_is_permission_missing() -> None:
    mine = _comp(1).model_copy(update={"authorized_by": None})
    flags, stored = _pushed(mine)
    assert flags == [SyncFlag.permission_missing]
    assert stored.totals.total == 13000


def _merged(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, CTX)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged.document


def test_two_devices_end_the_same_in_any_order() -> None:
    base = order([GRINGAS, BEER])
    one = base.model_copy(
        update={"lines": with_line(base, GRINGAS.id, t=10, discount=_comp(1, by=MANAGER))}
    )
    later_whole = base.model_copy(
        update={"lines": with_line(base, GRINGAS.id, t=20, discount=_comp(None, by=MANAGER, t=20))}
    )
    # another device takes a payment meanwhile: a fact added by id
    other = base.model_copy(update={"payments": [_pay(1, 4500, device=1, t=15)]})
    ends = []
    for docs in permutations([base, one, later_whole, other]):
        merged: p.Order | None = None
        for doc in docs:
            merged = _merged(merged, doc)
        assert merged is not None
        ends.append(merged.model_dump(mode="json", exclude={"updated_at"}))
        assert merged.lines[0].discount is not None
        assert merged.lines[0].discount.qty is None  # the later change wins
        assert [x.amount for x in merged.payments] == [4500]
    assert all(end == ends[0] for end in ends)
    ends = []
    for docs in permutations([base, one, other]):
        merged = None
        for doc in docs:
            merged = _merged(merged, doc)
        assert merged is not None
        ends.append(merged.model_dump(mode="json", exclude={"updated_at"}))
        assert merged.totals.total == 13000
    assert all(end == ends[0] for end in ends)


def _closed_with(thing: p.Discount, discount: p.Discount | None = None) -> p.Order:
    doc = order(
        [GRINGAS.model_copy(update={"discount": thing}), BEER],
        payments=[_pay(1, 13000 if discount is None else 11700)],
        discount=discount,
    )
    return _closed(doc)


def test_the_corte_counts_one_unit_as_a_courtesy() -> None:
    report = _report(shift(1), [_closed_with(_comp(1, by=MANAGER))], [], names=NAMES)
    assert report.courtesies == 8500
    assert [(c.line_id, c.qty, c.amount) for c in report.courtesy_items] == [
        (GRINGAS.id, Decimal(1), 8500)
    ]


def test_the_corte_courtesy_leaves_out_the_order_discounts_share() -> None:
    """10 % off the whole bill is a discount: its share of the unit still charged is no courtesy."""
    doc = _closed_with(_comp(1, by=MANAGER), discount=_percent("10"))
    assert doc.lines[0].amounts.discount == 8500 + 850
    report = _report(shift(1), [doc], [], names=NAMES)
    assert report.courtesies == 8500
    assert [(c.qty, c.amount) for c in report.courtesy_items] == [(Decimal(1), 8500)]


def test_a_whole_courtesy_on_the_corte_is_unchanged() -> None:
    report = _report(shift(1), [_closed_with(_comp(None, by=MANAGER))], [], names=NAMES)
    assert report.courtesies == 17000
    assert [(c.qty, c.amount) for c in report.courtesy_items] == [(Decimal(2), 17000)]


def test_the_gringa_paid_for_is_refunded_at_its_whole_price() -> None:
    """A dish refund takes the units paid for first; the free one is never offered (#1750)."""
    doc = _closed_with(_comp(1, by=MANAGER))
    assert refund_amount(doc, [(GRINGAS.id, Decimal(1))]) == 8500
    assert refund_amount(doc, [(GRINGAS.id, Decimal(2))]) is None
    whole = _closed_with(_comp(None, by=MANAGER))
    assert refund_amount(whole, [(GRINGAS.id, Decimal(1))]) is None


def test_a_free_unit_shares_nothing_of_odd_centavos() -> None:
    """3 units, 1 free, $100.01 left for 2: 5001 then 5000, then 0."""
    fact = LineFact(qty=Decimal(3), net=10001, live=True, free=1)
    assert [unit_share(fact, Decimal(d), Decimal(1)) for d in range(3)] == [5001, 5000, 0]
    assert unit_share(fact, Decimal(0), Decimal(3)) == 10001
    plain = LineFact(qty=Decimal(3), net=10001, live=True)
    assert [unit_share(plain, Decimal(d), Decimal(1)) for d in range(3)] == [3334, 3334, 3333]
