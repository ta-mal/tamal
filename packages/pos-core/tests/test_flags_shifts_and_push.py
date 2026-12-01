"""The flags, the shifts, the cash movements and a whole push
(docs/tamal/03-api-contract.md section 5)."""

import datetime as dt
from dataclasses import replace
from itertools import permutations
from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    LOC,
    MANAGER,
    OTHER_LOC,
    SHIFT,
    STAFF,
    STRANGER,
    T0,
    WAITER,
    at,
    cash,
    check,
    discount,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    shift,
    shift_close,
    uid,
    void,
    with_line,
    with_payment,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushEntity, PushOutcome, PushRequest
from tamal_pos_core import (
    PushContext,
    StoredDocuments,
    business_date,
    expected_cash_of,
    live_payments_of,
    merge_cash_movement,
    merge_order,
    merge_push,
    merge_shift,
    orders_of_open_shifts,
)

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
"""A server that knows the catalog and the staff."""
L1, P1 = uid(2, 1), uid(6, 1)


def flags_of(
    document: p.Order, ctx: PushContext = KNOWS, stored: p.Order | None = None
) -> list[SyncFlag]:
    merged = merge_order(stored, document, ctx)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    assert merged.document.flags == merged.result.flags  # the answer says what is stored
    return merged.result.flags


# Flags of an order --------------------------------------------------------------------------


def test_a_clean_order_has_no_flags() -> None:
    clean = order(
        [line(1)],
        payments=[payment(1, 1000)],
        events=[event(1)],
        status=p.OrderStatus.closed,
        closed_at=T0,
    )
    assert flags_of(clean) == []
    assert flags_of(clean, CTX) == []


def test_unknown_menu_item() -> None:
    stray = order([line(1)])
    stray = edit(stray, 1, lines=with_line(stray, L1, menu_item_id=uid(0, 999)))
    assert flags_of(stray) == [SyncFlag.unknown_menu_item]
    assert flags_of(stray, CTX) == []  # a server that was not told the catalog cannot say


def test_unknown_staff() -> None:
    assert flags_of(order([line(1, by=STRANGER)])) == [SyncFlag.unknown_staff]
    assert flags_of(order([line(1)], assigned_to=STRANGER)) == [SyncFlag.unknown_staff]
    assert flags_of(order([line(1)], events=[event(1, by=STRANGER)])) == [SyncFlag.unknown_staff]
    authorized = order([line(1)])
    authorized = edit(
        authorized,
        1,
        lines=with_line(authorized, L1, void=void(by=MANAGER, authorized_by=STRANGER)),
    )
    assert flags_of(authorized) == [SyncFlag.unknown_staff]


def test_permission_missing_for_a_void() -> None:
    sent = order([line(1)])
    sent = edit(sent, 1, lines=with_line(sent, L1, sent_at=at(1)))

    def voided(by: UUID, authorized_by: UUID | None = None) -> p.Order:
        return edit(
            sent, 2, lines=with_line(sent, L1, void=void(2, by=by, authorized_by=authorized_by))
        )

    assert flags_of(voided(WAITER)) == [SyncFlag.permission_missing]
    assert flags_of(voided(WAITER, authorized_by=CASHIER)) == [SyncFlag.permission_missing]
    assert flags_of(voided(WAITER, authorized_by=MANAGER)) == []
    assert flags_of(voided(MANAGER)) == []
    # taking back a line the kitchen never received needs nobody's permission
    unsent = order([line(1)])
    assert flags_of(edit(unsent, 2, lines=with_line(unsent, L1, void=void(2)))) == []


def test_permission_missing_looks_at_the_merged_order() -> None:
    """A waiter voids a line they hold as not sent, but another device had sent it."""
    base = order([line(1)])
    sent = edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))
    voided = edit(base, 20, lines=with_line(base, L1, void=void(20)))
    assert flags_of(voided) == []
    assert flags_of(voided, stored=sent) == [SyncFlag.permission_missing]
    assert flags_of(sent, stored=merge_order(None, voided, KNOWS).document) == [
        SyncFlag.permission_missing
    ]


def test_permission_missing_for_a_discount_a_reversal_a_cancellation_and_a_reopening() -> None:
    base = order([line(1)], payments=[payment(1, 900)])
    cases: list[dict[str, Any]] = [
        {"discount": discount(by=WAITER)},
        {"lines": with_line(base, L1, discount=discount(by=CASHIER))},
        {"payments": with_payment(base, P1, reversal=reversal(by=CASHIER))},
        {"events": [event(1, "cancelled", by=WAITER)]},
        {"events": [event(1, "reopened", by=CASHIER)]},
    ]
    for case in cases:
        assert flags_of(edit(base, 1, **case)) == [SyncFlag.permission_missing], case
    allowed: list[dict[str, Any]] = [
        {"discount": discount(by=WAITER, authorized_by=MANAGER)},
        {"payments": with_payment(base, P1, reversal=reversal(by=MANAGER))},
        {"events": [event(1, "reopened", by=CASHIER, authorized_by=MANAGER)]},
    ]
    for case in allowed:
        assert flags_of(edit(base, 1, **case)) == [], case


def conflict_after(base: p.Order, *devices: p.Order) -> list[SyncFlag]:
    """The flags after the devices pushed, the same in whichever order they arrived."""
    answers = []
    for arrival in permutations(devices):
        stored: p.Order | None = base
        for pushed in arrival:
            stored = merge_order(stored, pushed, CTX).document
        assert stored is not None
        answers.append(stored.flags)
    assert all(answer == answers[0] for answer in answers)
    return answers[0]


def test_sync_conflict_for_two_full_payments_on_one_open_order() -> None:
    """Each device charged the whole check. Each one's totals are right for what it knew, so
    the money rules have nothing to say: this is the flag for it."""
    base = order([line(1)])
    a = edit(base, 10, payments=[payment(1, 1000, t=10, device=1)])
    b = edit(base, 20, payments=[payment(1, 1000, t=20, device=2)])
    assert conflict_after(base, a) == []
    assert conflict_after(base, a, b) == [SyncFlag.sync_conflict]
    # it describes the document: it goes away when one of the payments is reversed
    fixed = edit(b, 30, payments=with_payment(b, uid(6, 1, 2), reversal=reversal(30)))
    assert conflict_after(base, a, b, fixed) == []


def test_sync_conflict_for_one_check_paid_twice_while_another_is_still_owed() -> None:
    two = [check(1), check(2)]
    base = order([line(1), line(2, t=1, check_n=2)], checks=two, split_mode=p.SplitMode.by_item)
    a = edit(base, 10, payments=[payment(1, 1000, t=10, device=1)])
    b = edit(base, 20, payments=[payment(1, 1000, t=20, device=2)])
    merged = merge_order(merge_order(base, a, CTX).document, b, CTX).document
    assert merged is not None and merged.totals.due == 0  # the order looks settled
    assert conflict_after(base, a, b) == [SyncFlag.sync_conflict]


def test_sync_conflict_for_a_closed_order_that_is_not_fully_paid() -> None:
    """One device closes a paid order; another had added a line it never saw."""
    base = order([line(1)])
    closed = edit(
        base, 20, status=p.OrderStatus.closed, closed_at=at(20), payments=[payment(1, 1000, t=20)]
    )
    late = edit(base, 10, lines=[*base.lines, line(1, 500, t=10, device=1)])
    assert conflict_after(base, closed) == []
    assert conflict_after(base, closed, late) == [SyncFlag.sync_conflict]


def test_sync_conflict_for_a_cancelled_order_that_was_charged() -> None:
    base = order([line(1)])
    paid = edit(base, 10, payments=[payment(1, 1000, t=10, device=1)])
    cancelled = edit(base, 20, status=p.OrderStatus.cancelled, cancelled_at=at(20))
    assert conflict_after(base, cancelled) == []
    assert conflict_after(base, paid, cancelled) == [SyncFlag.sync_conflict]


def test_business_date_adjusted() -> None:
    mexico = replace(
        CTX, business_date_of=lambda at: business_date(at, "America/Mexico_City", dt.time(5))
    )
    night = dt.datetime(2026, 12, 2, 1, 30, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
    right = order([line(1)], opened_at=night, business_date=dt.date(2026, 12, 1))
    assert flags_of(right, mexico) == []
    wrong = order([line(1)], opened_at=night, business_date=dt.date(2026, 12, 2))
    merged = merge_order(None, wrong, mexico)
    assert merged.result.flags == [SyncFlag.business_date_adjusted]
    assert merged.document is not None and merged.document.business_date == dt.date(2026, 12, 1)
    # decided once: a later push with the device's date changes nothing and adds nothing,
    # and neither does a later change of the location's cutoff
    again = merge_order(merged.document, wrong, mexico)
    assert again.result.outcome is PushOutcome.unchanged
    no_cutoff = replace(CTX, business_date_of=lambda at: dt.date(2026, 12, 2))
    assert merge_order(merged.document, wrong, no_cutoff).result.outcome is PushOutcome.unchanged
    # without the rule the device's date is kept
    assert merge_order(None, wrong, CTX).document == wrong


def test_the_business_date_of_an_instant() -> None:
    def local(hour: int, minute: int = 0) -> dt.datetime:
        return dt.datetime(2026, 12, 2, hour, minute, tzinfo=dt.timezone(dt.timedelta(hours=-6)))

    cutoff = dt.time(5)
    assert business_date(local(4, 59), "America/Mexico_City", cutoff) == dt.date(2026, 12, 1)
    assert business_date(local(5), "America/Mexico_City", cutoff) == dt.date(2026, 12, 2)
    # the same instant written in UTC is the same business date
    as_utc = local(4, 59).astimezone(dt.UTC)
    assert business_date(as_utc, "America/Mexico_City", cutoff) == dt.date(2026, 12, 1)


def test_shift_closed_for_a_payment_that_arrives_late() -> None:
    closed = replace(CTX, closed_shift_ids={SHIFT})
    base = order([line(1)])
    paid = edit(base, 10, payments=[payment(1, 1000, t=10)])
    assert flags_of(paid, closed) == [SyncFlag.shift_closed]
    assert flags_of(paid, closed, stored=base) == [SyncFlag.shift_closed]
    # it happened: the flag stays on the order through later pushes
    late = merge_order(base, paid, closed).document
    assert flags_of(edit(paid, 20, note="Listo"), CTX, stored=late) == [SyncFlag.shift_closed]
    # a payment the server already had when the shift closed is not late
    stored = merge_order(base, paid, CTX).document
    assert flags_of(edit(paid, 20, note="Listo"), closed, stored=stored) == []
    # a payment of another shift is not late either
    other = edit(base, 10, payments=[payment(1, 1000, t=10, shift_id=uid(8, 9))])
    assert flags_of(other, closed) == []


def test_clock_skew() -> None:
    now = at(1000)
    document = order([line(1)], t=900)
    on_time = replace(CTX, received_at=now, sent_at=at(990))
    assert flags_of(document, on_time) == []
    for sent_at in (at(1000 + 301), at(1000 - 301)):  # ahead or behind by more than 5 minutes
        assert flags_of(document, replace(on_time, sent_at=sent_at)) == [SyncFlag.clock_skew]
    assert flags_of(document, replace(on_time, sent_at=at(1000 + 299))) == []
    # the push clock is fine now, but the document was stamped in the future
    assert flags_of(order([line(1)], t=1400), on_time) == [SyncFlag.clock_skew]
    wide = replace(on_time, clock_skew_tolerance=dt.timedelta(hours=1))
    assert flags_of(order([line(1)], t=1400), wide) == []
    # only a document the push changed is marked: a repeat from a bad clock adds nothing
    stored = merge_order(None, document, CTX).document
    skewed = replace(on_time, sent_at=at(5000))
    assert merge_order(stored, document, skewed).result == merge_order(stored, document, CTX).result


def test_flags_come_in_the_contracts_order() -> None:
    document = order([line(1, by=STRANGER)])
    document = edit(document, 1, lines=with_line(document, L1, menu_item_id=uid(0, 999)))
    wrong = document.model_copy(update={"totals": document.totals.model_copy(update={"tax": 1})})
    assert flags_of(wrong) == [
        SyncFlag.totals_mismatch,
        SyncFlag.unknown_menu_item,
        SyncFlag.unknown_staff,
    ]


# Shifts -------------------------------------------------------------------------------------


def test_a_shifts_close_is_set_once() -> None:
    opened = shift()
    first = shift(t=10, close=shift_close(10, 150000))
    second = shift(t=20, close=shift_close(20, 99999))
    stored = merge_shift(None, opened, CTX)
    assert stored.result.outcome is PushOutcome.applied and stored.document == opened
    closed = merge_shift(stored.document, first, CTX)
    assert closed.result.outcome is PushOutcome.merged and closed.document == first
    late = merge_shift(closed.document, second, CTX)
    assert late.document is not None and late.document.close == first.close
    assert late.document.updated_at == at(20)
    # of two closes the earliest stands, whichever arrives first
    other_way = merge_shift(merge_shift(opened, second, CTX).document, first, CTX)
    assert other_way.document == late.document
    # a device that still holds it open does not reopen it
    stale = merge_shift(closed.document, shift(t=30), CTX)
    assert stale.document is not None and stale.document.status is p.ShiftStatus.closed


def test_a_shifts_opening_is_fixed_at_creation() -> None:
    opened = shift()
    changed = shift(t=10, opening_float=1, opened_by=WAITER, business_date=dt.date(2020, 1, 1))
    merged = merge_shift(opened, changed, CTX)
    assert merged.document == opened.model_copy(update={"updated_at": at(10)})


def test_pushing_the_same_shift_twice_changes_nothing() -> None:
    closed = shift(t=10, close=shift_close(10))
    first = merge_shift(None, closed, CTX)
    again = merge_shift(first.document, closed, CTX)
    assert again.result.outcome is PushOutcome.unchanged and again.document == first.document
    assert (again.result.entity, again.result.id) == (PushEntity.shift, closed.id)


def test_flags_of_a_shift() -> None:
    assert merge_shift(None, shift(opened_by=STRANGER), KNOWS).result.flags == [
        SyncFlag.unknown_staff
    ]
    closed_by_stranger = shift(t=10, close=shift_close(10, by=STRANGER))
    merged = merge_shift(shift(), closed_by_stranger, KNOWS)
    assert merged.result.flags == [SyncFlag.unknown_staff]
    assert merged.document is not None and merged.document.flags == [SyncFlag.unknown_staff]
    mexico = replace(
        CTX, business_date_of=lambda at: business_date(at, "America/Mexico_City", dt.time(5))
    )
    dated = merge_shift(None, shift(business_date=dt.date(2026, 11, 30)), mexico)
    assert dated.result.flags == [SyncFlag.business_date_adjusted]
    assert dated.document is not None and dated.document.business_date == dt.date(2026, 12, 1)
    late = replace(CTX, received_at=at(0), sent_at=at(4000))
    assert merge_shift(None, shift(), late).result.flags == [SyncFlag.clock_skew]
    claimed = shift(flags=[SyncFlag.totals_mismatch])
    assert merge_shift(None, claimed, CTX).result.flags == []  # ignored on push


def test_a_shift_of_another_location_is_rejected() -> None:
    merged = merge_shift(None, shift(location_id=OTHER_LOC), CTX)
    assert merged.result.outcome is PushOutcome.rejected and merged.document is None
    assert merge_shift(shift(location_id=OTHER_LOC), shift(), CTX).document is None


# Cash movements -----------------------------------------------------------------------------


def test_cash_movements_are_append_only_and_the_first_version_wins() -> None:
    first = cash(1, 350000)
    applied = merge_cash_movement(None, first, CTX)
    assert applied.result.outcome is PushOutcome.applied and applied.document == first
    assert (applied.result.entity, applied.result.id) == (PushEntity.cash_movement, first.id)
    edited = cash(1, 35000, note="Eran $350", flags=[SyncFlag.sync_conflict])
    again = merge_cash_movement(applied.document, edited, CTX)
    assert again.result.outcome is PushOutcome.unchanged and again.document == first
    assert again.result.flags == []
    # the mistake is fixed with a new movement that points at the first
    fix = cash(2, -315000, kind=p.CashMovementKind.correction, corrects_id=first.id)
    assert merge_cash_movement(None, fix, CTX).result.outcome is PushOutcome.applied


def test_flags_of_a_cash_movement() -> None:
    assert merge_cash_movement(None, cash(1, created_by=STRANGER), KNOWS).result.flags == [
        SyncFlag.unknown_staff
    ]
    assert merge_cash_movement(None, cash(1, authorized_by=STRANGER), KNOWS).result.flags == [
        SyncFlag.unknown_staff
    ]
    closed = replace(KNOWS, closed_shift_ids={uid(8, 1)})
    late_one = merge_cash_movement(None, cash(1), closed)
    assert late_one.result.flags == [SyncFlag.shift_closed]
    # the flags are stored on the movement, so a repeat gets the same answer
    assert late_one.document is not None and late_one.document.flags == [SyncFlag.shift_closed]
    repeat = merge_cash_movement(late_one.document, cash(1), KNOWS)
    assert repeat.result.outcome is PushOutcome.unchanged
    assert repeat.result.flags == [SyncFlag.shift_closed]
    claimed = cash(1, flags=[SyncFlag.shift_closed])  # what a device sends is ignored
    assert merge_cash_movement(None, claimed, KNOWS).document == cash(1)
    late = replace(KNOWS, received_at=at(0), sent_at=at(0))
    assert merge_cash_movement(None, cash(1, t=4000), late).result.flags == [SyncFlag.clock_skew]
    assert merge_cash_movement(None, cash(1), late).result.flags == []


def test_a_cash_movement_of_another_locations_shift_is_rejected() -> None:
    foreign = shift(location_id=OTHER_LOC)
    merged = merge_cash_movement(None, cash(1), CTX, foreign)
    assert merged.result.outcome is PushOutcome.rejected and merged.document is None
    assert merge_cash_movement(None, cash(1), CTX, shift()).result.outcome is PushOutcome.applied
    # a shift the server has not received yet is not a reason to refuse the movement
    assert merge_cash_movement(None, cash(1), CTX, None).result.outcome is PushOutcome.applied


# A whole push -------------------------------------------------------------------------------


def push(*documents: p.Order | p.Shift | p.CashMovement, location_id: UUID = LOC) -> PushRequest:
    return PushRequest(
        device_id=uid(0, 20),
        location_id=location_id,
        sent_at=at(0),
        orders=[x for x in documents if isinstance(x, p.Order)],
        shifts=[x for x in documents if isinstance(x, p.Shift)],
        cash_movements=[x for x in documents if isinstance(x, p.CashMovement)],
    )


def store(stored: StoredDocuments, request: PushRequest, ctx: PushContext = CTX) -> StoredDocuments:
    """What a server would do with the answer: write the documents that changed."""
    merged = merge_push(request, stored, ctx)
    return StoredDocuments(
        orders={**stored.orders, **{x.id: x for x in merged.orders}},
        shifts={**stored.shifts, **{x.id: x for x in merged.shifts}},
        cash_movements={**stored.cash_movements, **{x.id: x for x in merged.cash_movements}},
    )


def test_a_push_answers_one_result_per_document() -> None:
    request = push(order([line(1)]), shift(), cash(1), cash(2))
    merged = merge_push(request, StoredDocuments(), CTX)
    assert [(r.entity, r.outcome) for r in merged.results] == [
        (PushEntity.shift, PushOutcome.applied),
        (PushEntity.order, PushOutcome.applied),
        (PushEntity.cash_movement, PushOutcome.applied),
        (PushEntity.cash_movement, PushOutcome.applied),
    ]
    assert [r.id for r in merged.results] == [uid(8, 1), uid(9, 1), uid(5, 1), uid(5, 2)]
    assert (len(merged.orders), len(merged.shifts), len(merged.cash_movements)) == (1, 1, 2)


def test_pushing_the_same_batch_twice_gives_the_same_result_and_no_duplicates() -> None:
    request = push(
        order([line(1)], payments=[payment(1, 1000)]),
        shift(t=10, close=shift_close(10)),
        cash(1),
    )
    once = store(StoredDocuments(), request)
    again = merge_push(request, once, CTX)
    assert [r.outcome for r in again.results] == [PushOutcome.unchanged] * 3
    assert (again.orders, again.shifts, again.cash_movements) == ([], [], [])
    assert store(once, request) == once


def test_two_devices_push_the_same_order() -> None:
    base = order([line(1)])
    server = store(StoredDocuments(), push(base))
    a = edit(base, 10, lines=[*base.lines, line(1, 2800, t=10, device=1)])
    b = edit(base, 20, lines=[*base.lines, line(1, 5500, t=20, device=2)])
    first = merge_push(push(a), server, CTX)
    server = store(server, push(a))
    second = merge_push(push(b), server, CTX)
    assert [r.outcome for r in first.results + second.results] == [PushOutcome.merged] * 2
    assert [x.unit_price for x in second.orders[0].lines] == [1000, 2800, 5500]
    assert second.orders[0].totals.total == 9300


def test_a_push_for_another_location_is_rejected_whole() -> None:
    merged = merge_push(
        push(order([line(1)]), shift(), cash(1), location_id=OTHER_LOC), StoredDocuments(), CTX
    )
    assert [r.outcome for r in merged.results] == [PushOutcome.rejected] * 3
    assert (merged.orders, merged.shifts, merged.cash_movements) == ([], [], [])
    # one foreign document inside a good push does not take the others down
    mixed = merge_push(
        push(order([line(1)], location_id=OTHER_LOC), shift()), StoredDocuments(), CTX
    )
    assert [(r.entity, r.outcome) for r in mixed.results] == [
        (PushEntity.shift, PushOutcome.applied),
        (PushEntity.order, PushOutcome.rejected),
    ]


def test_a_shift_closed_by_the_same_push_does_not_make_its_payments_late() -> None:
    closing = shift(t=20, close=shift_close(20))
    paid = order([line(1)], payments=[payment(1, 1000, t=10, shift_id=closing.id)])
    together = merge_push(push(closing, paid, cash(1)), StoredDocuments(), CTX)
    assert [r.flags for r in together.results] == [[], [], []]
    # but once the server holds the shift as closed, a payment or a movement for it is late
    server = store(StoredDocuments(), push(closing))
    late = merge_push(push(paid, cash(1)), server, CTX)
    assert [r.flags for r in late.results] == [[SyncFlag.shift_closed]] * 2


def test_a_cash_movement_finds_its_shift_in_the_same_push_or_in_the_store() -> None:
    foreign = shift(location_id=OTHER_LOC)
    stored = StoredDocuments(shifts={foreign.id: foreign})
    assert merge_push(push(cash(1)), stored, CTX).results[0].outcome is PushOutcome.rejected


def test_an_id_twice_in_one_push_merges_in_turn() -> None:
    base = order([line(1)])
    more = edit(base, 10, lines=[*base.lines, line(1, t=10, device=1)])
    merged = merge_push(push(base, more, base), StoredDocuments(), CTX)
    assert [r.outcome for r in merged.results] == [
        PushOutcome.applied,
        PushOutcome.merged,
        PushOutcome.unchanged,
    ]
    assert len(merged.orders) == 1 and len(merged.orders[0].lines) == 2


def test_the_push_clock_reaches_every_document() -> None:
    late = replace(CTX, received_at=at(0))
    request = push(order([line(1)]), shift(), cash(1)).model_copy(update={"sent_at": at(4000)})
    merged = merge_push(request, StoredDocuments(), late)
    assert [r.flags for r in merged.results] == [[SyncFlag.clock_skew]] * 3


# The cash of a shift ------------------------------------------------------------------------


def test_the_expected_cash_of_a_shift_comes_from_its_documents() -> None:
    """Money rule 14, from what a snapshot carries for an open shift."""
    mine, other = shift(1), shift(2)
    paid = order(
        [line(1, 50000)],
        payments=[
            payment(1, 20000, method="cash", tip=1500, shift_id=mine.id),
            payment(2, 10000, method="card", tip=900, shift_id=mine.id),  # not cash
            payment(3, 5000, method="cash", shift_id=other.id),  # another drawer
            payment(4, 7000, method="cash", shift_id=mine.id).model_copy(
                update={"reversal": reversal(5)}
            ),  # taken back
        ],
    )
    movements = [
        cash(1, 30000, kind=p.CashMovementKind.cash_in),
        cash(2, 12000),  # a cash_out
        cash(3, 40000, kind=p.CashMovementKind.withdrawal),
        cash(4, -2000, kind=p.CashMovementKind.correction, corrects_id=uid(5, 2)),
        cash(5, 99999, shift_id=other.id),
    ]
    assert [x.id for x in live_payments_of(mine, [paid])] == [uid(6, 1), uid(6, 2)]
    expected = 150000 + (20000 + 1500) + 30000 - 12000 - 40000 - 2000
    assert expected_cash_of(mine, [paid], movements) == expected
    assert expected_cash_of(other, [paid], movements) == 150000 + 5000 - 99999
    assert expected_cash_of(mine, [], []) == 150000


def test_the_orders_a_snapshot_sends_for_its_open_shifts() -> None:
    mine, done = shift(1), shift(2, t=5, close=shift_close(5))
    still_open = order([line(1)], payments=[payment(1, 100, shift_id=mine.id)])
    closed = order(
        [line(1)],
        id=uid(9, 2),
        status=p.OrderStatus.closed,
        closed_at=T0,
        payments=[payment(2, 1000, shift_id=mine.id)],
    )
    cancelled = order(
        [line(1)],
        id=uid(9, 3),
        status=p.OrderStatus.cancelled,
        cancelled_at=T0,
        payments=[payment(3, 1000, shift_id=mine.id).model_copy(update={"reversal": reversal()})],
    )
    earlier = order(
        [line(1)],
        id=uid(9, 4),
        status=p.OrderStatus.closed,
        closed_at=T0,
        payments=[payment(4, 1000, shift_id=done.id)],
    )
    unpaid = order([], id=uid(9, 5), status=p.OrderStatus.cancelled, cancelled_at=T0)
    everything = [still_open, closed, cancelled, earlier, unpaid]
    sent = orders_of_open_shifts(everything, [mine, done])
    # not the open one (it travels in `open_orders`), not the one of a closed shift
    assert [x.id for x in sent] == [closed.id, cancelled.id]
