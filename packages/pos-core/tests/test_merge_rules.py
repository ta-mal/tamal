"""One named test for each merge rule of docs/tamal/03-api-contract.md section 5.

Devices A, B and C start from the same order and work offline. `any_order` pushes their copies
in every possible order and checks that the server ends with the same document each time.
"""

import datetime as dt
from decimal import Decimal as D
from itertools import permutations
from uuid import UUID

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
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushEntity, PushOutcome
from tamal_pos_core import merge_order

L1, L2, P1, C1, C2, C3 = uid(2, 1), uid(2, 2), uid(6, 1), uid(1, 1), uid(1, 2), uid(1, 3)


def server(*pushes: p.Order) -> p.Order:
    stored: p.Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected
        stored = merged.document
    assert stored is not None
    return stored


def any_order(base: p.Order, *devices: p.Order) -> p.Order:
    """The server's document after every device pushed, checked to be the same (flags too) in
    every order of arrival, and still a valid document of the contract."""
    results = [server(base, *arrival) for arrival in permutations(devices)]
    assert all(result == results[0] for result in results)
    assert p.Order.model_validate(results[0].model_dump(mode="json")) == results[0]
    return results[0]


def line_of(document: p.Order, line_id: object) -> p.OrderLine:
    return next(x for x in document.lines if x.id == line_id)


# One clock per fact, and checks that are never moved ---------------------------------------


def test_a_stale_device_cannot_undo_a_table_change_or_a_discount_it_never_saw() -> None:
    """With one clock per order, whoever wrote last would put back everything it held. Each
    fact has its own clock."""
    base = order([line(1, 10000)], table_id=TABLE, table_label="4")
    a = edit(base, 10, table_id=OTHER_TABLE, table_label="5", discount=discount("10", t=10))
    a = edit(a, 11, lines=with_line(a, L1, t=11, discount=discount("50", t=11)))
    # B never saw any of it, and writes later: a note and one more line
    b = edit(base, 20, note="Sin prisa", lines=[*base.lines, line(1, 2000, t=20, device=2)])
    merged = any_order(base, a, b)
    assert (merged.table_id, merged.table_label) == (OTHER_TABLE, "5")
    assert merged.discount == discount("10", t=10)
    assert line_of(merged, L1).discount == discount("50", t=11)
    assert merged.note == "Sin prisa" and len(merged.lines) == 2
    assert merged.totals.total == 4500 + 1800  # 50 % then 10 %, and the new line less 10 %
    assert merged.updated_at == at(20) and merged.flags == []


def test_the_check_of_a_line_does_not_depend_on_the_order_of_arrival() -> None:
    """Moving a line whose check the last writer removed to "the first check" would depend,
    with three devices, on who arrived first. Nothing is moved: a check stays while something
    points at it."""
    two = [check(1), check(2)]
    base = order([line(1)], checks=two, split_mode=p.SplitMode.by_item)
    a = edit(base, 10, lines=[*base.lines, line(1, 500, t=10, device=1, check_n=2)])
    b = edit(base, 20, checks=[check(3)], lines=with_line(base, L1, t=20, check_id=C3))
    c = edit(base, 30, checks=[check(1)])
    merged = any_order(base, a, b, c)
    assert merged.split_mode is p.SplitMode.by_item  # C wrote the split last: one check, C1
    assert [(x.id, x.seq, x.in_split) for x in merged.checks] == [
        (C1, 1, True),
        (C2, 2, False),  # A's line is on it
        (C3, 3, False),  # B moved line 1 there
    ]
    assert line_of(merged, uid(2, 1, 1)).check_id == C2 and line_of(merged, L1).check_id == C3
    assert merged.flags == [SyncFlag.sync_conflict]  # someone has to tidy the checks


def test_two_devices_that_change_the_same_unsent_line_end_with_one_line() -> None:
    """Without a way to say that a line replaces another, two waiters who each made "1 taco"
    into 2 on two devices would end with two lines of 2. The new line names the one it
    replaces, and of the lines that come from one original only one counts."""
    base = order([line(1, 1000, "1")])
    two = line(1, 1000, "2", t=10, device=1).model_copy(update={"replaces_line_id": L1})
    three = line(1, 1000, "3", t=20, device=2).model_copy(update={"replaces_line_id": L1})
    a = edit(base, 10, lines=[*base.lines, two])
    b = edit(base, 20, lines=[*base.lines, three])
    assert a.totals.total == 2000 and b.totals.total == 3000  # each device, alone, is right
    merged = any_order(base, a, b)
    assert [(x.id, x.superseded_by) for x in merged.lines] == [
        (L1, three.id),
        (two.id, three.id),
        (three.id, None),  # written last: it is the one that counts
    ]
    assert all(x.void is None for x in merged.lines)  # nobody voided anything
    assert merged.totals.total == 3000 and merged.flags == []
    # a third device that changes it again, later, takes its place in every order of arrival
    four = line(1, 1000, "4", t=30, device=3).model_copy(update={"replaces_line_id": two.id})
    c = edit(a, 30, lines=[*a.lines, four])
    again = any_order(base, a, b, c)
    assert [x.superseded_by for x in again.lines] == [four.id, four.id, four.id, None]
    assert again.totals.total == 4000


def test_a_line_a_station_received_beats_a_replacement_nobody_sent() -> None:
    """One device sent the line while another was changing it: the kitchen is cooking it, so
    it stands, and the change that never reached a station counts for nothing."""
    base = order([line(1, 1000, "1")])
    sent = edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))
    changed = line(1, 1000, "3", t=20, device=2).model_copy(update={"replaces_line_id": L1})
    b = edit(base, 20, lines=[*base.lines, changed])
    merged = any_order(base, sent, b)
    assert [(x.id, x.superseded_by) for x in merged.lines] == [(L1, None), (changed.id, L1)]
    assert merged.totals.total == 1000 and merged.flags == []
    # so a device cannot get around a void by "replacing" a line that was sent
    assert line_of(merged, L1).void is None


def test_two_replacements_that_were_both_sent_both_count_and_someone_must_look() -> None:
    base = order([line(1, 1000, "1")])
    two = line(1, 1000, "2", t=10, device=1).model_copy(
        update={"replaces_line_id": L1, "sent_at": at(11)}
    )
    three = line(1, 1000, "3", t=20, device=2).model_copy(
        update={"replaces_line_id": L1, "sent_at": at(21)}
    )
    a = edit(base, 11, lines=[*base.lines, two])
    b = edit(base, 21, lines=[*base.lines, three])
    merged = any_order(base, a, b)
    assert [x.superseded_by for x in merged.lines] == [three.id, None, None]
    assert merged.totals.total == 5000  # the kitchen is making both
    assert merged.flags == [SyncFlag.sync_conflict]


def test_a_voided_line_is_never_the_one_that_counts() -> None:
    base = order([line(1, 1000, "1")])
    two = line(1, 1000, "2", t=10, device=1).model_copy(update={"replaces_line_id": L1})
    a = edit(base, 10, lines=[*base.lines, two])
    gone = edit(a, 20, lines=with_line(a, two.id, void=void(20)))
    merged = any_order(base, a, gone)
    # the replacement was taken back: the original, which nobody voided, counts again
    assert [(x.superseded_by, x.void is None) for x in merged.lines] == [
        (None, True),
        (None, False),
    ]
    assert merged.totals.total == 1000


def test_what_a_line_replaces_is_part_of_what_it_is() -> None:
    base = order([line(1), line(2, t=1)])
    new = line(1, 1000, "2", t=10, device=1).model_copy(update={"replaces_line_id": L1})
    a = edit(base, 10, lines=[*base.lines, new])
    moved = edit(a, 20, lines=with_line(a, new.id, replaces_line_id=L2, superseded_by=L2))
    merged = server(base, a, moved)
    kept = line_of(merged, new.id)
    assert (kept.replaces_line_id, kept.superseded_by) == (L1, None)  # fixed, and worked out
    # a line that names one the order does not have simply stands by itself
    orphan = line(2, 500, t=30, device=1).model_copy(update={"replaces_line_id": uid(2, 999)})
    assert server(base, edit(base, 30, lines=[*base.lines, orphan])).totals.total == 2500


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
    merged = any_order(base, a, b)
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
    assert merged.result.flags == [SyncFlag.totals_mismatch]


# What never changes ---------------------------------------------------------------------------


def test_what_a_line_is_never_changes() -> None:
    base = order([line(1, 1000, "1")])
    changed = edit(base, 10, lines=with_line(base, L1, qty=D("3"), price=9900, name="Otro", seat=2))
    merged = merge_order(base, changed, CTX)
    assert merged.document is not None
    kept = merged.document.lines[0]
    assert (kept.qty, kept.price, kept.name, kept.seat) == (D("1"), 1000, "Item 0", None)
    assert merged.document.totals.total == 1000
    # the device believes in an amount the server does not hold: a manager should look
    assert merged.result.flags == [SyncFlag.totals_mismatch]
    other_tax = edit(base, 10, lines=with_line(base, L1, tax_rate=D("0")))
    assert merge_order(base, other_tax, CTX).result.flags == [SyncFlag.totals_mismatch]
    # a change that moves no money is ignored without a flag
    renamed = edit(base, 10, lines=with_line(base, L1, name="Otro", note="Sin cebolla"))
    assert merge_order(base, renamed, CTX).result.flags == []
    assert server(base, renamed).lines[0].name == "Item 0"


def test_the_short_name_of_a_line_is_part_of_what_it_is() -> None:
    sold = line(1).model_copy(update={"short_name": "PASTOR"})
    base = order([sold])
    assert server(base).lines[0].short_name == "PASTOR"
    renamed = edit(base, 10, lines=with_line(base, L1, short_name="ASADA"))
    cleared = edit(base, 20, lines=with_line(base, L1, short_name=None))
    assert any_order(base, renamed, cleared).lines[0].short_name == "PASTOR"


def test_whether_a_line_was_sold_by_weight_is_part_of_what_it_is() -> None:
    """TM-760: set once when the line is created; a later copy cannot flip or clear it."""
    sold = line(1).model_copy(update={"sold_by_weight": True})
    base = order([sold])
    assert server(base).lines[0].sold_by_weight is True
    flipped = edit(base, 10, lines=with_line(base, L1, sold_by_weight=False))
    cleared = edit(base, 20, lines=with_line(base, L1, sold_by_weight=None))
    assert any_order(base, flipped, cleared).lines[0].sold_by_weight is True


def test_what_happened_to_a_ticket_is_kept_like_any_event() -> None:
    base = order([line(1)], events=[event(1)])
    a = edit(base, 10, events=[*base.events, event(1, "print_failed", t=10, device=1)])
    b = edit(base, 20, events=[*base.events, event(1, "reprinted", t=20, device=2)])
    c = edit(base, 30, events=[*base.events, event(1, "print_rerouted", t=30, device=3)])
    merged = any_order(base, a, b, c)
    assert [x.kind.value for x in merged.events] == [
        "opened",
        "print_failed",
        "reprinted",
        "print_rerouted",
    ]
    assert merged.flags == []  # none of them needs a permission


def test_a_payment_is_never_edited() -> None:
    base = order([line(1)], payments=[payment(1, 1000)])
    changed = edit(base, 10, payments=with_payment(base, P1, amount=1, reference="9999"))
    merged = merge_order(base, changed, CTX)
    assert merged.document is not None
    assert merged.document.payments == base.payments
    assert merged.result.flags == [SyncFlag.totals_mismatch]


def test_events_are_append_only() -> None:
    base = order([line(1)], events=[event(1, "opened")])
    rewritten = edit(base, 10, events=[event(1, "precheck_printed", t=10)])
    assert server(base, rewritten).events == base.events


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


def test_a_checks_label_is_fixed_when_it_is_created() -> None:
    base = order([line(1)], checks=[check(1, label="Ana")])
    renamed = edit(base, 10, checks=[check(1, label="Beto")])
    assert server(base, renamed).checks[0].label == "Ana"


# Set once: the earliest one stands ------------------------------------------------------------


def test_sent_at_is_set_once_and_the_earliest_one_stands() -> None:
    base = order([line(1)])
    a = edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))
    b = edit(base, 20, lines=with_line(base, L1, sent_at=at(20)))
    stale = edit(base, 30)  # a device that does not know the line was sent does not un-send it
    assert line_of(any_order(base, a, b, stale), L1).sent_at == at(10)


def test_a_void_is_set_once_and_the_earliest_one_stands() -> None:
    base = order([line(1), line(2, t=1)])
    a = edit(base, 20, lines=with_line(base, L1, void=void(20, by=CASHIER)))
    b = edit(base, 10, lines=with_line(base, L1, void=void(10, by=MANAGER, was_prepared=True)))
    stale = edit(base, 30)  # never saw the void: it does not bring the line back
    merged = any_order(base, a, b, stale)
    assert line_of(merged, L1).void == void(10, by=MANAGER, was_prepared=True)
    assert merged.totals.total == 1000


def test_two_voids_at_the_same_instant_still_give_one_answer() -> None:
    base = order([line(1)])
    a = edit(base, 10, lines=with_line(base, L1, void=void(10, by=CASHIER)))
    b = edit(base, 10, lines=with_line(base, L1, void=void(10, by=MANAGER)))
    assert line_of(any_order(base, a, b), L1).void is not None


def test_a_reversal_is_set_once_and_the_earliest_one_stands() -> None:
    base = order([line(1)], payments=[payment(1, 1000)])
    a = edit(base, 20, payments=with_payment(base, P1, reversal=reversal(20, by=CASHIER)))
    b = edit(base, 10, payments=with_payment(base, P1, reversal=reversal(10)))
    merged = any_order(base, a, b, edit(base, 30))
    assert merged.payments[0].reversal == reversal(10, device_id=CTX.device_id)
    assert merged.totals.paid == 0


def test_the_order_an_order_was_merged_into_is_set_once() -> None:
    base = order([line(1)])
    a = edit(base, 10, merged_into_order_id=uid(9, 3))
    b = edit(base, 20, merged_into_order_id=uid(9, 2))
    # no instant comes with it, so of two answers the lower id stands, for every server
    assert any_order(base, a, b, edit(base, 30)).merged_into_order_id == uid(9, 2)


# Facts with their own clock: the last change wins -------------------------------------------


def test_each_fact_of_the_header_follows_its_own_last_change() -> None:
    base = order([line(1)], table_id=TABLE, table_label="4", guests=2)
    a = edit(base, 10, table_id=OTHER_TABLE, table_label="5", note="Cumpleaños")
    b = edit(base, 20, assigned_to=CASHIER, guests=3)
    c = edit(base, 30, note="Sin prisa", channel=p.OrderChannel.takeout)
    merged = any_order(base, a, b, c)
    assert (merged.table_id, merged.table_label) == (OTHER_TABLE, "5")  # only A touched it
    assert (merged.assigned_to, merged.guests) == (CASHIER, 3)  # only B
    assert (merged.note, merged.channel) == ("Sin prisa", p.OrderChannel.takeout)  # C, later
    assert merged.changed_at == p.OrderChangedAt(
        table=at(10), guests=at(20), assigned_to=at(20), note=at(30), channel=at(30)
    )
    assert merged.updated_at == at(30)


def test_the_name_of_a_table_less_order_has_its_own_clock() -> None:
    """#1246: a name given on one tablet, another one's change of the note cannot undo it, and
    the later name wins, whichever order the two arrive in."""
    base = order([line(1)], channel=p.OrderChannel.takeout)
    named = edit(base, 10, name="Barra 2")
    noted = edit(base, 20, note="Sin cebolla")
    renamed = edit(base, 30, name="Barra 3")
    merged = any_order(base, named, noted)
    assert (merged.name, merged.note) == ("Barra 2", "Sin cebolla")
    assert merged.changed_at.name == at(10) and merged.changed_at.note == at(20)
    assert any_order(base, named, noted, renamed).name == "Barra 3"
    # clearing the name is a change like any other
    cleared = edit(named, 40, name=None)
    assert any_order(named, cleared, renamed).name is None
    # an order from before the field has no name and no clock
    assert any_order(base, noted).name is None and any_order(base, noted).changed_at.name is None


def test_the_later_change_of_the_same_fact_wins() -> None:
    base = order([line(1)], table_id=TABLE)
    a = edit(base, 10, table_id=OTHER_TABLE)
    b = edit(base, 20, table_id=None)
    assert any_order(base, a, b).table_id is None
    # removing a discount is a change like any other
    discounted = edit(base, 5, discount=discount("10", t=5))
    removed = edit(discounted, 20, discount=None)
    another = edit(discounted, 10, discount=discount("50", t=10))
    assert any_order(discounted, removed, another).discount is None


def test_a_lines_check_and_discount_follow_their_own_last_change() -> None:
    base = order([line(1)], checks=[check(1), check(2)], split_mode=p.SplitMode.by_item)
    a = edit(base, 10, lines=with_line(base, L1, t=10, check_id=C2))
    b = edit(base, 20, lines=with_line(base, L1, t=20, discount=discount("10", t=20)))
    merged = any_order(base, a, b)
    kept = line_of(merged, L1)
    assert kept.check_id == C2 and kept.discount == discount("10", t=20)
    assert kept.changed_at == p.LineChangedAt(check=at(10), discount=at(20))
    assert [c.totals.total for c in merged.checks] == [0, 900]


def test_two_changes_at_the_same_instant_still_give_one_answer() -> None:
    base = order([line(1)], table_id=TABLE)
    a = edit(base, 10, table_id=OTHER_TABLE, guests=2, discount=discount("10", t=10))
    b = edit(base, 10, table_id=None, guests=7, discount=discount("20", t=10))
    merged = any_order(base, a, b)
    assert merged.guests in (2, 7) and merged.changed_at.guests == at(10)


def test_a_change_without_its_clock_loses_to_any_change_with_one() -> None:
    """What a broken client gets: it changed the table and did not move the clock."""
    base = order([line(1)], table_id=TABLE)
    forgot = edit(base, 50, forget_clocks=True, table_id=None)
    proper = edit(base, 10, table_id=OTHER_TABLE)
    assert any_order(base, forgot, proper).table_id == OTHER_TABLE


# The split and the checks -------------------------------------------------------------------


def test_the_split_follows_its_last_change_whole() -> None:
    base = order([line(1, 9000)])
    thirds = [check(1), check(2), check(3)]
    a = edit(base, 10, split_mode=p.SplitMode.by_item, checks=[check(1), check(7)])
    b = edit(base, 20, split_mode=p.SplitMode.equal, checks=thirds)
    merged = any_order(base, a, b)
    assert merged.split_mode is p.SplitMode.equal and merged.changed_at.split == at(20)
    assert [(c.id, c.seq, c.in_split) for c in merged.checks] == [
        (C1, 1, True),
        (C2, 2, True),
        (C3, 3, True),
    ]  # A's other check is gone: nothing points at it
    assert [c.equal_part for c in merged.checks] == [
        p.EqualPart(part=n, parts=3) for n in (1, 2, 3)
    ]
    assert [c.totals.total for c in merged.checks] == [3000, 3000, 3000]
    assert merged.flags == []


def test_a_split_by_seat_shares_what_has_no_seat_whatever_the_order_of_arrival() -> None:
    """#1289: the dish with no seat is divided between the checks of the split; a dish another
    tablet adds meanwhile joins the shared ones, and every order of arrival ends the same."""
    seated = [
        line(1, 1000).model_copy(update={"seat": 1}),
        line(2, 2000, check_n=2).model_copy(update={"seat": 2}),
    ]
    two = [check(1), check(2)]
    base = order([*seated, line(3, 1001)], checks=two, split_mode=p.SplitMode.by_item)
    a = edit(base, 10, split_mode=p.SplitMode.by_seat, checks=two)
    b = edit(base, 20, lines=[*base.lines, line(4, 3, device=1, t=20)])
    merged = any_order(base, a, b)
    assert merged.split_mode is p.SplitMode.by_seat
    assert [c.equal_part for c in merged.checks] == [None, None]
    # shared: 1001 + 3 = 1004, 502 each; the totals are what the rules give (rate 16 % in 'line')
    assert [c.totals.total for c in merged.checks] == [1502, 2502]
    assert sum(c.totals.total for c in merged.checks) == merged.totals.total == 4004
    assert merged.flags == []


def test_two_splits_at_the_same_instant_still_give_one_answer() -> None:
    base = order([line(1, 9000)])
    two = [check(1), check(2)]
    a = edit(base, 10, split_mode=p.SplitMode.by_item, checks=two)
    b = edit(base, 10, split_mode=p.SplitMode.equal, checks=two)  # same checks, another mode
    assert any_order(base, a, b).changed_at.split == at(10)
    c = edit(base, 10, split_mode=p.SplitMode.equal, checks=[check(1), check(3, seq=2)])
    assert len(any_order(base, a, b, c).checks) == 2


def test_the_checks_of_the_split_keep_their_numbers() -> None:
    """The device numbers the checks of its split. The server only numbers the ones outside."""
    base = order([line(1)], checks=[check(1), check(2)], split_mode=p.SplitMode.by_item)
    paid = edit(base, 10, payments=[payment(1, 500, check_n=2, t=10, device=1)])
    gaps = [check(1), check(7, seq=5)]
    resplit = edit(base, 20, checks=gaps, split_mode=p.SplitMode.by_item)
    merged = any_order(base, paid, resplit)
    assert [(c.id, c.seq, c.in_split) for c in merged.checks] == [
        (C1, 1, True),
        (uid(1, 7), 5, True),
        (C2, 6, False),
    ]


def test_checks_outside_the_split_are_numbered_in_the_order_of_their_ids() -> None:
    scattered = [UUID(int=n) for n in (977, 13, 541, 101, 7919, 31, 389, 5)]
    others = [check(n, id=key) for n, key in enumerate(scattered, 2)]
    base = order([line(1)], checks=[check(1), *others], split_mode=p.SplitMode.by_item)
    devices = []
    for n, key in enumerate(scattered, 1):
        paid = payment(1, 100, t=10 + n, device=n).model_copy(update={"check_id": key})
        devices.append(edit(base, 10 + n, payments=[paid]))
    one_check = edit(base, 50, checks=[check(1)], split_mode=p.SplitMode.none)
    merged = server(base, *devices, one_check)
    assert [c.id for c in merged.checks] == [C1, *sorted(scattered)]
    assert [c.seq for c in merged.checks] == list(range(1, 10))
    assert server(base, one_check, *reversed(devices)) == merged


def test_a_check_with_a_payment_survives_another_devices_split() -> None:
    two = [check(1), check(2)]
    base = order([line(1), line(2, t=1, check_n=2)], checks=two, split_mode=p.SplitMode.by_item)
    a = edit(base, 10, payments=[payment(1, 1000, check_n=2, t=10, device=1)])
    b = edit(  # later, B puts everything back on one check: it never saw the payment
        base,
        20,
        checks=[check(1)],
        split_mode=p.SplitMode.none,
        lines=with_line(base, L2, t=20, check_id=C1),
    )
    merged = any_order(base, a, b)
    assert [(c.id, c.seq, c.in_split) for c in merged.checks] == [(C1, 1, True), (C2, 2, False)]
    assert merged.payments[0].check_id == C2  # the payment stays where it was taken
    by_check = {c.id: c.totals for c in merged.checks}
    assert (by_check[C1].total, by_check[C1].due) == (2000, 2000)
    assert (by_check[C2].total, by_check[C2].paid, by_check[C2].due) == (0, 1000, -1000)
    assert (merged.totals.total, merged.totals.paid, merged.totals.due) == (2000, 1000, 1000)
    assert merged.flags == [SyncFlag.sync_conflict]


def test_a_check_outside_the_split_joins_an_equal_split_and_takes_the_next_number() -> None:
    base = order([line(1, 9000)], checks=[check(1), check(2)], split_mode=p.SplitMode.by_item)
    a = edit(base, 10, payments=[payment(1, 1000, check_n=2, t=10, device=1)])
    thirds = [check(1), check(7, seq=2), check(8, seq=3)]
    b = edit(base, 20, checks=thirds, split_mode=p.SplitMode.equal)
    merged = any_order(base, a, b)
    assert [(c.id, c.seq, c.in_split) for c in merged.checks] == [
        (C1, 1, True),
        (uid(1, 7), 2, True),
        (uid(1, 8), 3, True),
        (C2, 4, False),  # 2 was taken
    ]
    assert [c.equal_part for c in merged.checks] == [
        p.EqualPart(part=n, parts=4) for n in (1, 2, 3, 4)
    ]
    assert [c.totals.total for c in merged.checks] == [2250, 2250, 2250, 2250]


def test_a_check_outside_the_split_goes_away_when_nothing_points_at_it() -> None:
    two = [check(1), check(2)]
    base = order([line(1)], checks=two, split_mode=p.SplitMode.by_item)
    a = edit(base, 10, lines=[*base.lines, line(1, 500, t=10, device=1, check_n=2)])
    b = edit(base, 20, checks=[check(1)], split_mode=p.SplitMode.none)
    conflict = any_order(base, a, b)
    assert [c.in_split for c in conflict.checks] == [True, False]
    assert conflict.flags == [SyncFlag.sync_conflict]
    # someone moves the line to the check that is left: the other check and the flag go away
    tidy = edit(conflict, 30, lines=with_line(conflict, uid(2, 1, 1), t=30, check_id=C1))
    fixed = server(base, a, b, tidy)
    assert [c.id for c in fixed.checks] == [C1] and fixed.flags == []
    assert fixed.totals.total == 1500
    # and an old copy that still has the line on check 2 does not bring the check back
    assert server(base, a, b, tidy, a) == fixed


def test_a_fiscal_status_only_moves_forward_and_keeps_its_check() -> None:
    two = [check(1), check(2)]
    base = order([line(1)], checks=two, split_mode=p.SplitMode.by_item)
    stamped = [check(1), check(2, fiscal_status=p.FiscalStatus.stamped)]
    a = edit(base, 10, forget_clocks=True, checks=stamped)
    asked = [check(1), check(2, fiscal_status=p.FiscalStatus.requested)]
    b = edit(base, 20, forget_clocks=True, checks=asked)
    c = edit(base, 30, checks=[check(1)], split_mode=p.SplitMode.none)
    merged = any_order(base, a, b, c)
    assert [(x.id, x.in_split, x.fiscal_status) for x in merged.checks] == [
        (C1, True, p.FiscalStatus.none),
        (C2, False, p.FiscalStatus.stamped),
    ]


def test_a_checks_status_is_computed_from_its_payments() -> None:
    two = [check(1), check(2, status=p.CheckStatus.paid)]  # what the device says is ignored
    base = order([line(1), line(2, t=1, check_n=2)], checks=two, split_mode=p.SplitMode.by_item)
    assert [c.status for c in server(base).checks] == [p.CheckStatus.open] * 2
    a = edit(base, 10, payments=[payment(1, 1000, t=10, device=1)])
    b = edit(base, 20, payments=[payment(1, 400, check_n=2, t=20, device=2)])
    merged = any_order(base, a, b)
    assert [c.status for c in merged.checks] == [p.CheckStatus.paid, p.CheckStatus.open]
    back = edit(a, 30, payments=with_payment(a, uid(6, 1, 1), reversal=reversal(30)))
    assert [c.status for c in any_order(base, a, b, back).checks] == [p.CheckStatus.open] * 2


# Status -------------------------------------------------------------------------------------


def _closed(document: p.Order, t: float, device: int = 1) -> p.Order:
    due = document.totals.due
    paid = [*document.payments, payment(9, due, t=t, device=device)] if due > 0 else []
    paid = paid or document.payments
    return edit(document, t, status=p.OrderStatus.closed, closed_at=at(t), payments=paid)


def test_the_status_only_moves_forward() -> None:
    base = order([line(1)])
    closed = _closed(base, 10)
    still_open = edit(base, 20, note="Sin prisa")  # written later, by a device that did not know
    merged = any_order(base, closed, still_open)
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
    merged = any_order(base, closed, reopened)
    assert (merged.status, merged.reopen_count, merged.closed_at) == (p.OrderStatus.open, 1, None)
    # the same device closing it again moves forward within the new count
    again = edit(reopened, 30, status=p.OrderStatus.closed, closed_at=at(30))
    assert any_order(base, closed, reopened, again).closed_at == at(30)


def test_two_devices_reopening_the_same_check_make_one_reopening_and_keep_both_events() -> None:
    """#803: pinned to what the tablet says (`orderStore.reopen.test.ts`, same numbers). A tablet's
    reopen raises `reopen_count` by one from what it holds and keeps `closed_at`."""
    base = order([line(1)])
    closed = _closed(base, 10)

    def reopen(n: int, t: float) -> p.Order:
        return edit(
            closed,
            t,
            status=p.OrderStatus.open,
            reopen_count=1,
            events=[event(n, "reopened", t=t, by=MANAGER)],
        )

    a, b = reopen(1, 20), reopen(2, 22)
    merged = any_order(base, closed, a, b)
    assert (merged.status, merged.reopen_count, merged.closed_at) == (
        p.OrderStatus.open,
        1,
        at(10),
    )
    assert [e.kind for e in merged.events if e.kind is p.OrderEventKind.reopened] == [
        p.OrderEventKind.reopened
    ] * 2
    assert merged.flags == []
    # one of them closes it again: the check is closed for both, on its first close time
    again = edit(a, 30, status=p.OrderStatus.closed)
    merged = any_order(base, closed, again, b)
    assert (merged.status, merged.reopen_count, merged.closed_at) == (
        p.OrderStatus.closed,
        1,
        at(10),
    )


def test_a_close_beats_a_cancellation_of_the_same_order() -> None:
    base = order([line(1)])
    closed = _closed(base, 10)
    cancelled = edit(base, 20, status=p.OrderStatus.cancelled, cancelled_at=at(20))
    merged = any_order(base, closed, cancelled)
    assert merged.status is p.OrderStatus.closed and merged.totals.paid == 1000
    assert (merged.closed_at, merged.cancelled_at) == (at(10), None)


def test_of_two_closes_the_earliest_instant_stands() -> None:
    base = order([line(1)], payments=[payment(1, 1000)])
    a = edit(base, 20, status=p.OrderStatus.closed, closed_at=at(20))
    b = edit(base, 10, status=p.OrderStatus.closed, closed_at=at(10))
    assert any_order(base, a, b).closed_at == at(10)


# Amounts and outcomes -----------------------------------------------------------------------


def test_amounts_are_recomputed_after_merging() -> None:
    base = order([line(1, 1000)], discount=discount("10"))
    a = edit(base, 10, lines=[*base.lines, line(1, 2000, t=10, device=1)])
    b = edit(base, 20, payments=[payment(1, 900, t=20, device=2)])
    merged = any_order(base, a, b)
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
    assert merged.result.flags == [SyncFlag.totals_mismatch]
    assert merged.document is not None and merged.document.totals == right.totals
    assert merged.document.flags == [SyncFlag.totals_mismatch]


def test_a_wrong_amount_on_a_line_or_a_check_is_a_mismatch_too() -> None:
    right = order([line(1, 1000)])
    amounts = right.lines[0].amounts.model_copy(update={"net": 999})
    wrong_line = right.model_copy(update={"lines": with_line(right, L1, amounts=amounts)})
    totals = right.checks[0].totals.model_copy(update={"total": 999})
    wrong_check = right.model_copy(
        update={"checks": [right.checks[0].model_copy(update={"totals": totals})]}
    )
    for wrong in (wrong_line, wrong_check):
        assert merge_order(None, wrong, CTX).result.flags == [SyncFlag.totals_mismatch]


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
    claims = order([line(1)], flags=[SyncFlag.clock_skew, SyncFlag.sync_conflict])
    merged = merge_order(None, claims, CTX)
    assert merged.result.flags == [] and merged.document is not None
    assert merged.document.flags == []


def test_a_flag_about_what_happened_stays() -> None:
    right = order([line(1)])
    wrong = right.model_copy(update={"totals": right.totals.model_copy(update={"total": 1})})
    flagged = merge_order(None, wrong, CTX)
    fixed = merge_order(flagged.document, edit(right, 10), CTX)
    assert fixed.result.flags == [SyncFlag.totals_mismatch]
    # and the answer to any later push of that order repeats it
    again = merge_order(fixed.document, edit(right, 10), CTX)
    assert again.result.outcome is PushOutcome.unchanged
    assert again.result.flags == [SyncFlag.totals_mismatch]


def test_a_duplicate_folio_flag_set_by_the_endpoint_is_kept() -> None:
    """The merge cannot see other orders. Whoever stores the documents adds the flag, and the
    merge keeps it from then on."""
    stored = order([line(1)], flags=[SyncFlag.duplicate_folio])
    merged = merge_order(stored, edit(stored, 10, note="Listo"), CTX)
    assert merged.result.flags == [SyncFlag.duplicate_folio]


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


_ABSURD_MODIFIER = p.LineModifier.model_construct(
    group_id=uid(4, 1), option_id=uid(5, 1), name="Mod", price_delta=-(2**53 - 1), qty=10**15
)


@pytest.mark.parametrize(
    "facts",
    [
        {"tax_rate": D("-1")},  # would divide by zero
        {"tax_rate": D("-0.1")},
        {"modifiers": [_ABSURD_MODIFIER]},  # qty x unit has more digits than Decimal computes
        {"qty": D("1e40")},
        {"qty": D("NaN")},
    ],
    ids=["rate -1", "negative rate", "absurd modifier", "absurd qty", "qty NaN"],
)
def test_a_stored_order_outside_the_bounds_of_the_contract_does_not_crash_the_merge(
    facts: dict[str, object],
) -> None:
    # A document stored before the bounds existed never went through today's models.
    base = order([line(1)])
    stored = base.model_copy(update={"lines": [base.lines[0].model_copy(update=facts)]})
    merged = merge_order(stored, edit(base, 10, note="sin cebolla"), CTX)
    assert merged.result.outcome is PushOutcome.rejected and merged.document is None
    assert merged.result.message == "the order's amounts cannot be computed"


def test_a_check_number_beyond_the_contract_is_rejected_not_stored() -> None:
    # The split ends at check 9999 and a line still points at a check outside it: that check
    # would be number 10000, which no document can carry.
    last = [check(9999), check(1, in_split=False)]
    pushed = order([line(1, check_n=1)], checks=last)
    merged = merge_order(None, pushed, CTX)
    assert merged.result.outcome is PushOutcome.rejected and merged.document is None
    # and a stored check that is already beyond it
    base = order([line(1)])
    stored = base.model_copy(update={"checks": [base.checks[0].model_copy(update={"seq": 10**6})]})
    assert merge_order(stored, edit(base, 10, note="x"), CTX).result.outcome is PushOutcome.rejected


def test_who_did_what_stays_as_first_reported() -> None:
    base = order([line(1, by=WAITER)])
    changed = edit(base, 10, lines=with_line(base, L1, created_by=CASHIER))
    assert server(base, changed).lines[0].created_by == WAITER


def test_merging_two_different_documents_is_the_callers_mistake() -> None:
    with pytest.raises(ValueError, match="different documents"):
        merge_order(order([line(1)]), order([line(1)], id=uid(9, 2)), CTX)
