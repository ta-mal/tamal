"""#1708 (proposed, recommended default "spei-caja", waiter loop r27, extends #1576 and #1632): a
tip paid by bank transfer (SPEI) is owed to the waiter like a card tip. The restaurant holds the
money in its bank, so the drawer pays it to her in cash at "Recibir". So is a tip on a voucher or
on "Otro" (a vale): the restaurant holds that money too.

- `owed_by_drawer`: true for `transfer`, `voucher` and `other` as for `card` (#1576), whoever took
  the payment. A QR tip is not yet (TODO #871, before any location turns QR on).
- The same `tip_payout` pays it (`pays`), only to the waiter who held the table when it was paid
  (#1591); the server stores it unflagged, and flags one to anybody else (never refused).
- The corte owes it (`tips_owed_to_waiters`) until a payout pays it; the payout leaves the drawer
  (`expected_cash`) as a card tip's does. The transfer itself never enters the drawer.
- Refunded after its payout, it stays paid and the corte lists it as paid but no longer earned
  (#1592).

Pedro (WAITER) charges Mesa 5 by transfer on his phone: 155.00 with a 15.50 tip. Shift `OPEN`
(id 8-1) has a float of 1,500.00. Fixed clocks: `at(seconds)`.
"""

from uuid import UUID

import pytest
from pos_documents import MANAGER, TABLE, WAITER, at, edit, event, line, order, payment, reversal
from test_drawer_cash_tips_1632 import FLOAT, _corte, _to
from test_tip_payout_checks_1591 import ANA, _arrive
from test_waiter_tips_1576 import OPEN, OTHER

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core.shifts import expected_cash_of
from tamal_pos_core.tip_payout import owed_by_drawer, pays, tips_paid_of

SALE, TIP = 15500, 1550
NON_CASH = ("transfer", "voucher", "other")


def _spei(n: int = 3, *, method: str = "transfer", tip: int = TIP, by: UUID = WAITER,
          t: float = 20, table: UUID | None = TABLE) -> p.Order:  # fmt: skip
    """Pedro's Mesa 5 paid by `method` (a transfer unless named), taken by `by`."""
    pay = payment(n, SALE, method=method, tip=tip, t=t, shift_id=OPEN.id)
    pay = pay.model_copy(update={"created_by": by})
    doc = order([line(n, SALE)], payments=[pay], id=UUID(int=1700 + n), folio=f"A-{n:04d}",
                table_id=table)  # fmt: skip
    closing = event(n, "closed", t=t + 1)
    return edit(doc, t + 1, status=p.OrderStatus.closed, closed_at=at(t + 1), events=[closing])


def _id(doc: p.Order) -> UUID:
    return doc.payments[0].id


@pytest.mark.parametrize("method", NON_CASH)
def test_a_non_cash_tip_is_owed_by_the_drawer_like_a_card_tip(method: str) -> None:
    for by in (WAITER, MANAGER):  # whoever took it, as a card tip
        doc = _spei(method=method, by=by)
        assert owed_by_drawer(doc.payments[0], doc)
        payout = _to(WAITER, [_id(doc)], amount=TIP)
        assert tips_paid_of([payout], orders=[doc]) == {_id(doc): payout.id}
        assert pays(payout, _id(doc), {_id(doc): doc})
    # a counter sale's too, as a card tip (#1632 keeps only cash tips to tables)
    counter = _spei(method=method, table=None)
    assert owed_by_drawer(counter.payments[0], counter)
    no_tip = _spei(method=method, tip=0)
    assert not owed_by_drawer(no_tip.payments[0], no_tip)


def test_a_qr_tip_is_not_owed_by_the_drawer_yet() -> None:
    """TODO #871: QR is not on at any location; decide it before one turns it on."""
    doc = _spei(method="qr")
    assert not owed_by_drawer(doc.payments[0], doc)


def test_the_server_stores_her_payout_unflagged_and_flags_one_to_another_waiter() -> None:
    doc = _spei()
    honest = _to(WAITER, [_id(doc)], amount=TIP)
    assert _arrive([doc], honest)[honest.id].flags == []
    to_ana = _to(ANA, [_id(doc)], amount=TIP, n=2)
    held = _arrive([doc], to_ana)
    assert SyncFlag.tip_not_theirs in held[to_ana.id].flags
    assert tips_paid_of(list(held.values()), orders=[doc]) == {}  # still owed to Pedro


def test_the_corte_owes_it_until_paid_and_the_payout_leaves_the_drawer() -> None:
    doc = _spei()
    before = _corte([doc], [])
    # 1,500.00: the transfer and its tip are in the bank, never in the drawer
    assert before.expected_cash == FLOAT == 150000
    assert (before.tips_owed_to_waiters, before.tips_paid_to_waiters) == (TIP, 0)
    payout = _to(WAITER, [_id(doc)], amount=TIP)
    after = _corte([doc], [payout])
    # 1,500.00 - 15.50: the cashier paid Pedro his transfer tip in cash
    assert after.expected_cash == FLOAT - TIP == 148450
    assert after.expected_cash == expected_cash_of(OPEN, [doc], [payout], shifts=[OPEN, OTHER])
    assert (after.tips_owed_to_waiters, after.tips_paid_to_waiters) == (0, TIP)
    # round 27: two transfer tips of 15.50 and 33.00 are owed together
    second = _spei(4, tip=3300, t=30)
    assert _corte([doc, second], []).tips_owed_to_waiters == 4850
    # where waiters do not collect, nothing is owed
    assert _corte([doc], [], collects=False).tips_owed_to_waiters == 0


def test_a_refund_after_its_payout_keeps_it_paid_and_the_corte_says_so() -> None:
    doc = _spei()
    payout = _to(WAITER, [_id(doc)], amount=TIP, t=40)
    gone = doc.payments[0].model_copy(update={"reversal": reversal(50)})
    refunded = edit(doc, 50, payments=[gone])
    report = _corte([refunded], [payout])
    assert (report.tips_owed_to_waiters, report.tips_paid_reversed) == (0, TIP)
    [row] = report.tips_paid_reversed_items
    assert (row.method, row.staff_id, row.payout_id) == (
        p.PaymentMethod.transfer,
        WAITER,
        payout.id,
    )
    # refunded before any payout: owed to nobody, nothing listed
    unpaid = _corte([refunded], [])
    assert (unpaid.tips_owed_to_waiters, unpaid.tips_paid_reversed) == (0, 0)
