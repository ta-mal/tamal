"""#1750 (proposed, recommended default "devolver-sin-cortesia"): a unit a courtesy freed is
never refunded.

Mesa 1 closed: 2 Gringas at $85.00, one of them a courtesy (`Discount.qty` 1), and a beer, paid
in cash. "Devolver un platillo" gives back the Gringa paid for ($85.00). The free one cost the
guest nothing, so nothing goes back for it: the tablet does not offer it (`refund_amount` says
None), and a refund that names it anyway (an older or stale tablet, or two devices that each
gave back "the" Gringa) is stored and flagged `sync_conflict`, never refused, and the rule gives
nothing for it. Any order of arrival ends the same. Fixed clocks: `at(seconds)`.
"""

from decimal import Decimal as D
from itertools import permutations
from uuid import UUID

from pos_documents import (
    ITEMS,
    MANAGER,
    T0,
    TABLE,
    at,
    edit,
    event,
    line,
    order,
    payment,
    with_line,
)
from test_dish_refund_1679 import CHECKED, _corte, _merge, _refund, _with
from test_waiter_tips_1576 import OPEN

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.dish_refund import cash_out, refund_amount, refunds_off, standing_refunds

GRINGA_PRICE = 8500
"""Each Gringa, IVA inside."""


def _courtesy(qty: int | None) -> p.Discount:
    return p.Discount(
        kind=p.DiscountKind.courtesy, qty=qty, reason_code="queja", at=at(10), by=MANAGER
    )


def _mesa1(qty: int | None = 1, *, comped: bool = True) -> p.Order:
    """2 Gringas, `qty` of them free (None: both, the whole line), and a $45.00 beer; paid in
    cash and closed. `comped=False`: a copy that never saw the courtesy, the same payment."""
    gringas = line(1, GRINGA_PRICE, "2", item=1).model_copy(update={"sent_at": at(1)})
    doc = order([gringas, line(2, 4500, item=2)], table_id=TABLE, folio="D-0002")
    free = with_line(doc, gringas.id, t=10, discount=_courtesy(qty))
    total = edit(doc, 10, lines=free).totals.total
    pays = [payment(1, total, method="cash", t=20, shift_id=OPEN.id)]
    closing = event(1, "closed", t=22)
    return edit(
        doc,
        22,
        lines=free if comped else doc.lines,
        payments=pays,
        status=p.OrderStatus.closed,
        closed_at=at(22),
        events=[closing],
    )


def _gringas(doc: p.Order) -> UUID:
    return doc.lines[0].id


def test_the_tablet_rule_offers_the_gringa_paid_for_and_never_the_free_one() -> None:
    doc = _mesa1()
    gringas = _gringas(doc)
    assert refund_amount(doc, [(gringas, D(1))]) == GRINGA_PRICE
    assert refund_amount(doc, [(gringas, D(2))]) is None  # the second one is the free one
    paid_back = _with(doc, _refund(1, doc, [(gringas, "1")], amount=GRINGA_PRICE))
    assert refund_amount(paid_back, [(gringas, D(1))]) is None


def test_a_whole_courtesy_has_nothing_to_refund() -> None:
    doc = _mesa1(None)
    assert doc.lines[0].amounts.net == 0
    assert refund_amount(doc, [(_gringas(doc), D(1))]) is None
    flagged = _merge(_with(doc, _refund(1, doc, [(_gringas(doc), "1")], amount=0)))
    assert SyncFlag.sync_conflict in flagged.flags


def test_a_refund_of_the_free_gringa_is_stored_flagged_and_pays_out_nothing() -> None:
    doc = _mesa1()
    gringas = _gringas(doc)
    paid = _refund(1, doc, [(gringas, "1")], amount=GRINGA_PRICE, t=60)
    honest = _merge(_with(doc, paid))
    assert SyncFlag.sync_conflict not in honest.flags
    free = _refund(2, doc, [(gringas, "1")], amount=0, t=70)
    stored = _merge(_with(doc, paid, free))
    assert SyncFlag.sync_conflict in stored.flags  # never refused: stored, for a manager
    assert [e.id for e in stored.events if e.kind is p.OrderEventKind.dish_refunded] == [
        paid.id, free.id,
    ]  # fmt: skip
    assert [(r.computed, r.over) for r in standing_refunds(stored)] == [
        (GRINGA_PRICE, False), (0, True),
    ]  # fmt: skip
    report = _corte([stored])
    assert [(r.amount, r.over) for r in report.dish_refund_items] == [
        (GRINGA_PRICE, False), (0, True),
    ]  # fmt: skip
    assert report.dish_refunds == GRINGA_PRICE
    assert cash_out(report.dish_refund_items) == GRINGA_PRICE  # nothing more left the drawer
    assert report.expected_cash == _corte([doc]).expected_cash - GRINGA_PRICE


def test_both_gringas_at_once_is_over_and_the_rule_gives_only_the_one_paid_for() -> None:
    doc = _mesa1()
    both = _with(doc, _refund(1, doc, [(_gringas(doc), "2")], amount=GRINGA_PRICE))
    assert refunds_off(both)
    assert [(r.computed, r.over) for r in standing_refunds(both)] == [(GRINGA_PRICE, True)]
    # skeptic review round 1: it was honest on a 0.29.0 tablet and its $85.00 went out, so it
    # uses up the Gringa paid for: no tablet offers it again
    assert refund_amount(both, [(_gringas(doc), D(1))]) is None
    at_zero = _with(doc, _refund(1, doc, [(_gringas(doc), "2")], amount=0))
    assert refund_amount(at_zero, [(_gringas(doc), D(1))]) == GRINGA_PRICE  # no money went


def test_lo_mas_vendido_takes_off_the_gringa_an_old_tablets_2_of_2_gave_back() -> None:
    """#1859's "Lo más vendido" reads the rule's ledger: the over "2 of 2, $85.00" took the
    Gringa paid for, so no Gringa is left on the list, and the rows still add up to the day."""
    doc = _mesa1()
    both = _with(doc, _refund(1, doc, [(_gringas(doc), "2")], amount=GRINGA_PRICE))
    day = T0.date()
    rows, total = day_sales(
        [both], group_by=SalesGroupBy.item, start=day, end=day, timezone="America/Mexico_City"
    )
    assert [(r.key, r.units, r.net_sales) for r in rows] == [(str(ITEMS[2]), D(1), 4500)]
    assert total.dish_refunds == GRINGA_PRICE
    assert sum(r.net_sales for r in rows) + total.dish_refunds == total.net_sales


def test_a_courtesy_and_a_refund_from_two_devices_end_the_same_in_either_order() -> None:
    """A phone whose copy never got the courtesy gives back one Gringa at $85.00; the register's
    copy has 1 of 2 free and, later, gives back "the other" at $0.00. Merged in either order: the
    phone's takes the Gringa paid for, the register's names the free one: over and flagged."""
    comped, plain = _mesa1(), _mesa1(comped=False)
    phone = _with(plain, _refund(1, plain, [(_gringas(plain), "1")], amount=GRINGA_PRICE, t=60))
    register = _with(comped, _refund(2, comped, [(_gringas(comped), "1")], amount=0, t=70))
    ends = []
    for first, second in permutations([register, phone]):
        stored = merge_order(None, first, CHECKED).document
        merged = merge_order(stored, second, CHECKED).document
        assert merged is not None
        assert merged.lines[0].discount is not None and merged.lines[0].discount.qty == 1
        ends.append((
            # the events as facts by id (a document lists them in the order they arrived)
            sorted((e.model_dump(mode="json") for e in merged.events), key=lambda e: e["id"]),
            merged.model_dump(mode="json", exclude={"updated_at", "events"}),
            [(r.event.id, r.computed, r.over) for r in standing_refunds(merged)],
            _corte([merged]).expected_cash,
        ))  # fmt: skip
    assert ends[0] == ends[1]
    _events, end, rows, cash = ends[0]
    assert [(computed, over) for _, computed, over in rows] == [(GRINGA_PRICE, False), (0, True)]
    assert "sync_conflict" in end["flags"]
    assert (
        cash == _corte([comped]).expected_cash - GRINGA_PRICE
    )  # nothing went out for the free one
