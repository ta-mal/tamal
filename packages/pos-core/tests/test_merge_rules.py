"""One named test for each merge rule of docs/tamal/03-api-contract.md section 5.

Two devices, A and B, start from the same order and work offline. `both_ways` pushes their
copies in the two possible orders, for the rules where the order of arrival must not matter.
"""

import datetime as dt
from decimal import Decimal as D

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    LOC,
    MANAGER,
    OTHER_LOC,
    OTHER_TABLE,
    TABLE,
    WAITER,
    at,
    check,
    discount,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    uid,
    void,
    with_line,
    with_payment,
)

from tamal_contracts import pos as p
from tamal_contracts.money import totals_match
from tamal_contracts.sync import PushEntity, PushOutcome
from tamal_pos_core import merge_order

L1, L2, P1, C1, C2 = uid(2, 1), uid(2, 2), uid(6, 1), uid(1, 1), uid(1, 2)


def server(*pushes: p.Order) -> p.Order:
    stored: p.Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected
        stored = merged.document
    assert stored is not None
    return stored


def both_ways(base: p.Order, a: p.Order, b: p.Order) -> p.Order:
    """The server's document after A and B push, checked to be the same in either order."""
    one, other = server(base, a, b), server(base, b, a)
    assert one == other
    return one


def line_of(document: p.Order, line_id: object) -> p.OrderLine:
    return next(x for x in document.lines if x.id == line_id)


# Union by id --------------------------------------------------------------------------------


def test_lines_payments_and_events_are_a_union_by_id() -> None:
    """The ticket's case: two devices add different lines to one order while offline."""
    base = order([line(1)], events=[event(1)])
    a = edit(base, 10, lines=[*base.lines, line(1, 2800, t=10, device=1)])
    b = edit(
        base,
        20,
        lines=[*base.lines, line(1, 5500, t=20, device=2)],
        payments=[payment(1, 1000, t=20, device=2)],
        events=[*base.events, event(1, "precheck_printed", t=20, device=2)],
    )
    merged = both_ways(base, a, b)
    assert [x.id for x in merged.lines] == [L1, uid(2, 1, 1), uid(2, 1, 2)]
    assert [x.id for x in merged.payments] == [uid(6, 1, 2)]
    assert [x.id for x in merged.events] == [uid(7, 1), uid(7, 1, 2)]


def test_something_missing_from_a_push_is_unknown_not_deleted() -> None:
    full = order([line(1), line(2, t=1)], payments=[payment(1, 500)], events=[event(1)])
    partial = edit(full, 10, lines=full.lines[:1], payments=[], events=[])
    merged = merge_order(full, partial, CTX)
    assert merged.document is not None
    assert [x.id for x in merged.document.lines] == [L1, L2]
    assert len(merged.document.payments) == 1 and len(merged.document.events) == 1
    assert merged.document.totals.total == 2000 and merged.document.totals.paid == 500


def test_a_merged_document_lists_its_facts_by_time_then_id() -> None:
    late, early = line(1, t=30), line(2, t=10)
    merged = server(order([late, early], events=[event(2, t=5), event(1, t=5)]))
    assert [x.id for x in merged.lines] == [L2, L1]
    assert [x.id for x in merged.events] == [uid(7, 1), uid(7, 2)]


def test_the_same_id_twice_in_one_document_counts_once() -> None:
    doubled = order([line(1)]).model_copy(update={"lines": [line(1, 1000), line(1, 7000)]})
    merged = merge_order(None, doubled, CTX)
    assert merged.document is not None and len(merged.document.lines) == 1
    assert merged.document.totals.total == 1000  # the first one in the document counts
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [p.SyncFlag.totals_mismatch]


def test_events_are_append_only() -> None:
    base = order([line(1)], events=[event(1, "opened")])
    rewritten = edit(base, 10, events=[event(1, "cancelled", t=10)])
    assert server(base, rewritten).events == base.events


# Fixed at creation --------------------------------------------------------------------------


def test_a_lines_facts_are_fixed_at_creation() -> None:
    base = order([line(1, 1000, "1")])
    changed = edit(
        base, 10, lines=with_line(base, L1, qty=D("3"), unit_price=9900, name="Otro", seat=2)
    )
    merged = merge_order(base, changed, CTX)
    assert merged.document is not None
    kept = merged.document.lines[0]
    assert (kept.qty, kept.unit_price, kept.name, kept.seat) == (D("1"), 1000, "Item 0", None)
    assert merged.document.totals.total == 1000
    # the device believes in an amount the server does not hold: a manager should look
    assert merged.result.flags == [p.SyncFlag.totals_mismatch]
    other_tax = edit(base, 10, lines=with_line(base, L1, tax_rate=D("0")))
    assert merge_order(base, other_tax, CTX).result.flags == [p.SyncFlag.totals_mismatch]
    # a change that moves no money is ignored without a flag
    renamed = edit(base, 10, lines=with_line(base, L1, name="Otro", note="Sin cebolla"))
    assert merge_order(base, renamed, CTX).result.flags == []


def test_a_payment_is_never_edited() -> None:
    base = order([line(1)], payments=[payment(1, 1000)])
    changed = edit(base, 10, payments=with_payment(base, P1, amount=1, reference="9999"))
    merged = merge_order(base, changed, CTX)
    assert merged.document is not None
    assert merged.document.payments == base.payments
    assert merged.result.flags == [p.SyncFlag.totals_mismatch]


def test_the_header_of_an_order_is_fixed_at_creation() -> None:
    base = order([line(1)])
    changed = edit(
        base,
        10,
        folio="Z-9999",
        business_date=dt.date(2020, 1, 1),
        opened_at=at(-500),
        opened_by=CASHIER,
        device_id=uid(0, 99),
    )
    merged = server(base, changed)
    assert merged.model_copy(update={"updated_at": base.updated_at}) == base


# Set once -----------------------------------------------------------------------------------


def test_sent_at_is_set_once_and_the_first_one_wins() -> None:
    base = order([line(1)])
    a = edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))
    b = edit(base, 20, lines=with_line(base, L1, sent_at=at(20)))
    assert line_of(server(base, a, b), L1).sent_at == at(10)
    assert line_of(server(base, b, a), L1).sent_at == at(20)
    # a device that does not know the line was sent does not un-send it
    assert line_of(server(base, a, edit(base, 30)), L1).sent_at == at(10)


def test_a_void_is_set_once_and_the_first_one_wins() -> None:
    base = order([line(1), line(2, t=1)])
    a = edit(base, 10, lines=with_line(base, L1, void=void(10, by=MANAGER)))
    b = edit(base, 20, lines=with_line(base, L1, void=void(20, by=CASHIER)))
    assert line_of(server(base, a, b), L1).void == void(10, by=MANAGER)
    assert line_of(server(base, b, a), L1).void == void(20, by=CASHIER)
    # a later push from a device that never saw the void does not bring the line back
    stale = edit(base, 30)
    merged = server(base, a, stale)
    assert line_of(merged, L1).void is not None and merged.totals.total == 1000


def test_a_reversal_is_set_once_and_the_first_one_wins() -> None:
    base = order([line(1)], payments=[payment(1, 1000)])
    a = edit(base, 10, payments=with_payment(base, P1, reversal=reversal(10)))
    b = edit(base, 20, payments=with_payment(base, P1, reversal=reversal(20, by=CASHIER)))
    assert server(base, a, b).payments[0].reversal == reversal(10)
    assert server(base, b, a).payments[0].reversal == reversal(20, by=CASHIER)
    merged = server(base, a, edit(base, 30))
    assert merged.payments[0].reversal is not None and merged.totals.paid == 0


def test_set_once_fields_of_different_facts_do_not_depend_on_arrival() -> None:
    base = order([line(1), line(2, t=1)], payments=[payment(1, 500)])
    a = edit(base, 10, lines=with_line(base, L1, void=void(10), sent_at=at(9)))
    b = edit(
        base,
        20,
        lines=with_line(base, L2, sent_at=at(20)),
        payments=with_payment(base, P1, reversal=reversal(20)),
    )
    merged = both_ways(base, a, b)
    assert line_of(merged, L1).void is not None and line_of(merged, L2).sent_at == at(20)
    assert merged.payments[0].reversal is not None


# Last writer wins ---------------------------------------------------------------------------


def test_a_lines_check_and_discount_follow_the_last_writer() -> None:
    base = order([line(1)], checks=[check(1), check(2)], split_mode=p.SplitMode.by_item)
    a = edit(base, 10, lines=with_line(base, L1, check_id=C2, discount=discount("50", t=10)))
    b = edit(base, 20, lines=with_line(base, L1, discount=discount("10", t=20)))
    merged = both_ways(base, a, b)  # B wrote last, whoever pushed last
    kept = line_of(merged, L1)
    assert kept.check_id == C1 and kept.discount == discount("10", t=20)
    assert merged.totals.total == 900


def test_the_order_discount_the_split_and_the_checks_follow_the_last_writer() -> None:
    base = order([line(1, 9000)])
    a = edit(base, 10, discount=discount("50", t=10))
    b = edit(
        base,
        20,
        discount=discount("10", t=20),
        split_mode=p.SplitMode.equal,
        checks=[check(1, (1, 3)), check(2, (2, 3)), check(3, (3, 3))],
    )
    merged = both_ways(base, a, b)
    assert merged.discount == discount("10", t=20) and merged.split_mode is p.SplitMode.equal
    assert [c.totals.total for c in merged.checks] == [2700, 2700, 2700]


def test_the_table_the_guests_the_waiter_and_the_note_follow_the_last_writer() -> None:
    base = order([line(1)], table_id=TABLE, table_label="4", guests=2)
    a = edit(base, 10, table_id=OTHER_TABLE, table_label="5", guests=6, note="Cumpleaños")
    b = edit(base, 20, assigned_to=CASHIER, guests=3)
    merged = both_ways(base, a, b)
    # the whole header is B's, because B wrote last: it never saw the change of table
    assert (merged.table_id, merged.table_label, merged.guests) == (TABLE, "4", 3)
    assert (merged.assigned_to, merged.note) == (CASHIER, None)
    assert merged.updated_at == at(20)


def test_an_older_push_does_not_undo_the_last_writer() -> None:
    base = order([line(1)], table_id=TABLE)
    newer = edit(base, 20, table_id=OTHER_TABLE)
    older = edit(base, 10, table_id=None, lines=[*base.lines, line(1, t=10, device=1)])
    merged = server(base, newer, older)
    assert merged.table_id == OTHER_TABLE and len(merged.lines) == 2  # its line still counts


def test_on_a_tie_of_updated_at_the_server_keeps_what_it_has() -> None:
    base = order([line(1)], table_id=TABLE)
    a = edit(base, 10, table_id=OTHER_TABLE)
    b = edit(base, 10, table_id=None)
    assert server(base, a, b).table_id == OTHER_TABLE
    assert server(base, b, a).table_id is None


# The checks ---------------------------------------------------------------------------------


def test_a_check_with_a_payment_survives_another_devices_split() -> None:
    two = [check(1), check(2)]
    base = order([line(1), line(2, t=1, check_n=2)], checks=two, split_mode=p.SplitMode.by_item)
    a = edit(base, 10, payments=[payment(1, 1000, check_n=2, t=10, device=1)])
    b = edit(  # later, B puts everything back on one check: it never saw the payment
        base,
        20,
        checks=[check(1)],
        split_mode=p.SplitMode.none,
        lines=with_line(base, L2, check_id=C1),
    )
    merged = both_ways(base, a, b)
    assert [(c.id, c.seq) for c in merged.checks] == [(C1, 1), (C2, 2)]
    assert merged.payments[0].check_id == C2
    by_check = {c.id: c.totals for c in merged.checks}
    assert (by_check[C1].total, by_check[C1].due) == (2000, 2000)
    assert (by_check[C2].total, by_check[C2].paid, by_check[C2].due) == (0, 1000, -1000)
    assert (merged.totals.total, merged.totals.paid, merged.totals.due) == (2000, 1000, 1000)
    assert p.Order.model_validate(merged.model_dump(mode="json")) == merged


def test_a_kept_check_joins_an_equal_split_and_gets_a_free_number() -> None:
    base = order([line(1, 9000)], checks=[check(1), check(2)], split_mode=p.SplitMode.by_item)
    a = edit(base, 10, payments=[payment(1, 1000, check_n=2, t=10, device=1)])
    thirds = [check(1, (1, 3)), check(7, (2, 3)), check(8, (3, 3))]
    thirds = [c.model_copy(update={"seq": n}) for n, c in enumerate(thirds, 1)]
    b = edit(base, 20, checks=thirds, split_mode=p.SplitMode.equal)
    merged = both_ways(base, a, b)
    assert [c.id for c in merged.checks] == [C1, uid(1, 7), uid(1, 8), C2]
    assert [c.seq for c in merged.checks] == [1, 2, 3, 4]  # 2 was taken: the kept check is 4
    assert [c.equal_part for c in merged.checks] == [
        p.EqualPart(part=n, parts=4) for n in (1, 2, 3, 4)
    ]
    assert [c.totals.total for c in merged.checks] == [2250, 2250, 2250, 2250]
    assert p.Order.model_validate(merged.model_dump(mode="json")) == merged


def test_a_line_on_a_check_the_last_writer_removed_moves_to_the_first_check() -> None:
    base = order([line(1)], checks=[check(1), check(2)], split_mode=p.SplitMode.by_item)
    a = edit(base, 10, lines=[*base.lines, line(1, 500, t=10, device=1, check_n=2)])
    b = edit(base, 20, checks=[check(1)], split_mode=p.SplitMode.none)
    merged = both_ways(base, a, b)
    assert [c.id for c in merged.checks] == [C1]
    assert line_of(merged, uid(2, 1, 1)).check_id == C1 and merged.totals.total == 1500


# Status -------------------------------------------------------------------------------------


def _closed(document: p.Order, t: float) -> p.Order:
    due = document.totals.due
    paid = [*document.payments, payment(9, due, t=t, device=1)] if due > 0 else document.payments
    return edit(document, t, status=p.OrderStatus.closed, closed_at=at(t), payments=paid)


def test_the_status_only_moves_forward() -> None:
    base = order([line(1)])
    closed = _closed(base, 10)
    still_open = edit(base, 20, note="Sin prisa")  # written later, by a device that did not know
    merged = both_ways(base, closed, still_open)
    assert merged.status is p.OrderStatus.closed and merged.closed_at == at(10)
    assert merged.note == "Sin prisa"


def test_a_reopening_wins_with_the_higher_reopen_count() -> None:
    base = order([line(1)])
    closed = _closed(base, 10)
    reopened = edit(
        closed,
        20,
        status=p.OrderStatus.open,
        reopen_count=1,
        closed_at=None,
        events=[event(1, "reopened", t=20, by=MANAGER)],
    )
    merged = both_ways(base, closed, reopened)
    assert (merged.status, merged.reopen_count, merged.closed_at) == (p.OrderStatus.open, 1, None)
    # the same device closing it again moves forward within the new count
    again = _closed(reopened, 30)
    assert server(base, closed, reopened, again).closed_at == at(30)
    # and a stale copy of the first close does not close it back
    assert server(base, reopened, closed).status is p.OrderStatus.open


def test_the_instant_of_a_close_is_set_once() -> None:
    base = order([line(1)], payments=[payment(1, 1000)])
    a = edit(base, 10, status=p.OrderStatus.closed, closed_at=at(10))
    b = edit(base, 20, status=p.OrderStatus.closed, closed_at=at(20))
    assert server(base, a, b).closed_at == at(10)
    assert server(base, b, a).closed_at == at(20)


def test_a_close_beats_a_cancellation_of_the_same_order() -> None:
    base = order([line(1)])
    closed = _closed(base, 10)
    cancelled = edit(base, 20, status=p.OrderStatus.cancelled, cancelled_at=at(20))
    merged = both_ways(base, closed, cancelled)
    assert merged.status is p.OrderStatus.closed and merged.totals.paid == 1000
    assert (merged.closed_at, merged.cancelled_at) == (at(10), None)


def test_a_close_without_its_instant_takes_it_from_the_trail() -> None:
    """The tables refuse a closed order with no `closed_at`; the sale is not refused for it."""
    trail = [event(1, "closed", t=3), event(2, "receipt_printed", t=5), event(3, "closed", t=4)]
    assert server(order([], status=p.OrderStatus.closed, events=trail, t=7)).closed_at == at(4)
    gone = [event(1, "cancelled", t=6, by=MANAGER)]
    cancelled = order([], status=p.OrderStatus.cancelled, events=gone, t=8)
    assert server(cancelled).cancelled_at == at(6)
    # with no such event, the document's last change
    assert server(order([], status=p.OrderStatus.closed, t=7)).closed_at == at(7)
    assert server(order([], status=p.OrderStatus.cancelled, t=8)).cancelled_at == at(8)
    # and it does not depend on who arrives first
    base = order([line(1)], payments=[payment(1, 1000)])
    closed = edit(base, 10, status=p.OrderStatus.closed, events=[event(1, "closed", t=9)])
    assert both_ways(base, closed, edit(base, 20, note="Listo")).closed_at == at(9)


def test_the_order_an_order_was_merged_into_is_set_once() -> None:
    base = order([line(1)])
    a = edit(base, 10, merged_into_order_id=uid(9, 2))
    b = edit(base, 20, merged_into_order_id=uid(9, 3))
    assert server(base, a, b).merged_into_order_id == uid(9, 2)
    assert server(base, a, edit(base, 30)).merged_into_order_id == uid(9, 2)


# Amounts and outcomes -----------------------------------------------------------------------


def test_amounts_are_recomputed_after_merging() -> None:
    base = order([line(1, 1000)], discount=discount("10"))
    a = edit(base, 10, lines=[*base.lines, line(1, 2000, t=10, device=1)])
    b = edit(base, 20, payments=[payment(1, 900, t=20, device=2)])
    merged = both_ways(base, a, b)
    # neither device ever held these totals, and neither was wrong
    assert (merged.totals.total, merged.totals.paid, merged.totals.due) == (2700, 900, 1800)
    assert totals_match(merged) and merged.flags == []


def test_totals_that_disagree_are_stored_and_flagged_not_rejected() -> None:
    right = order([line(1, 1000, "3")])
    wrong = right.model_copy(
        update={"totals": right.totals.model_copy(update={"total": right.totals.total + 1})}
    )
    merged = merge_order(None, wrong, CTX)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [p.SyncFlag.totals_mismatch]
    assert merged.document is not None and merged.document.totals == right.totals
    assert merged.document.flags == [p.SyncFlag.totals_mismatch]


def test_a_wrong_amount_on_a_line_or_a_check_is_a_mismatch_too() -> None:
    right = order([line(1, 1000)])
    amounts = right.lines[0].amounts.model_copy(update={"net": 999})
    wrong_line = right.model_copy(update={"lines": with_line(right, L1, amounts=amounts)})
    totals = right.checks[0].totals.model_copy(update={"total": 999})
    wrong_check = right.model_copy(
        update={"checks": [right.checks[0].model_copy(update={"totals": totals})]}
    )
    for wrong in (wrong_line, wrong_check):
        assert merge_order(None, wrong, CTX).result.flags == [p.SyncFlag.totals_mismatch]


def test_pushing_the_same_document_twice_changes_nothing() -> None:
    document = order([line(1)], payments=[payment(1, 400)], events=[event(1)])
    first = merge_order(None, document, CTX)
    assert (first.result.entity, first.result.id) == (PushEntity.order, document.id)
    assert first.result.outcome is PushOutcome.applied and first.changed
    again = merge_order(first.document, document, CTX)
    assert again.result.outcome is PushOutcome.unchanged and not again.changed
    assert again.document == first.document == document


def test_a_push_that_teaches_the_server_something_is_merged() -> None:
    base = order([line(1)])
    more = edit(base, 10, lines=[*base.lines, line(1, t=10, device=1)])
    merged = merge_order(base, more, CTX)
    assert merged.result.outcome is PushOutcome.merged and merged.changed
    # an old copy teaches nothing
    assert merge_order(merged.document, base, CTX).result.outcome is PushOutcome.unchanged


def test_flags_are_set_by_the_server_and_ignored_on_push() -> None:
    claims = order([line(1)], flags=[p.SyncFlag.clock_skew, p.SyncFlag.shift_closed])
    merged = merge_order(None, claims, CTX)
    assert merged.result.flags == [] and merged.document is not None
    assert merged.document.flags == []


def test_a_flag_stays_until_someone_clears_it() -> None:
    right = order([line(1)])
    wrong = right.model_copy(update={"totals": right.totals.model_copy(update={"total": 1})})
    flagged = merge_order(None, wrong, CTX)
    fixed = merge_order(flagged.document, edit(right, 10), CTX)
    assert fixed.result.flags == [p.SyncFlag.totals_mismatch]
    # and the answer to any later push of that order repeats it
    again = merge_order(fixed.document, edit(right, 10), CTX)
    assert again.result.outcome is PushOutcome.unchanged
    assert again.result.flags == [p.SyncFlag.totals_mismatch]


# Rejected -----------------------------------------------------------------------------------


def test_an_order_of_another_location_is_rejected() -> None:
    foreign = order([line(1)], location_id=OTHER_LOC)
    merged = merge_order(None, foreign, CTX)
    assert merged.result.outcome is PushOutcome.rejected and merged.document is None
    assert merged.result.message and not merged.changed
    # an id that already belongs to another location's order cannot be taken over
    mine = order([line(1)], location_id=LOC)
    assert merge_order(foreign, mine, CTX).result.outcome is PushOutcome.rejected


def test_an_order_whose_amounts_do_not_fit_the_contract_is_rejected() -> None:
    absurd = order([line(1)]).model_copy(
        update={"lines": [line(1, 2**53 - 1, "999999999999")], "updated_at": at(1)}
    )
    merged = merge_order(None, absurd, CTX)
    assert merged.result.outcome is PushOutcome.rejected and merged.document is None


def test_who_did_what_stays_as_first_reported() -> None:
    base = order([line(1, by=WAITER)])
    changed = edit(base, 10, lines=with_line(base, L1, created_by=CASHIER))
    assert server(base, changed).lines[0].created_by == WAITER


def test_merging_two_different_documents_is_the_callers_mistake() -> None:
    with pytest.raises(ValueError, match="different documents"):
        merge_order(order([line(1)]), order([line(1)], id=uid(9, 2)), CTX)
