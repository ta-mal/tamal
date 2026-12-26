"""The flags, the shifts, the cash movements and a whole push
(docs/tamal/03-api-contract.md section 5)."""

import datetime as dt
from collections.abc import Callable
from dataclasses import replace
from itertools import permutations
from typing import Any
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    LOC,
    MANAGER,
    OTHER_LOC,
    PROOF_KEYS,
    SHIFT,
    STAFF,
    STRANGER,
    T0,
    WAITER,
    at,
    authorization,
    cash,
    check,
    discount,
    edit,
    event,
    line,
    order,
    payment,
    pin_session,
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
from tamal_contracts.sync import PushEntity, PushOutcome, PushRejection, PushRequest, as_json
from tamal_pos_core import (
    PushContext,
    StoredDocuments,
    business_date,
    expected_cash_of,
    kitchen_voids,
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
    alone = order([line(1)], opened_by=STRANGER, assigned_to=STRANGER)
    assert flags_of(alone) == [SyncFlag.unknown_staff]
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


def test_sync_conflict_when_the_tips_of_a_check_together_pass_its_total() -> None:
    """Each tablet kept its own tip under the cap (a tip is at most the check's total, tips
    already on the check counted), yet two offline payments together exceed it (#713). Both
    are stored; a manager looks."""
    base = order([line(1)])
    a = edit(base, 10, payments=[payment(1, 500, t=10, device=1, tip=700)])
    b = edit(base, 20, payments=[payment(1, 500, t=20, device=2, tip=700)])
    assert conflict_after(base, a) == []
    assert conflict_after(base, a, b) == [SyncFlag.sync_conflict]
    merged = merge_order(merge_order(base, a, CTX).document, b, CTX).document
    assert merged is not None
    assert [x.tip for x in merged.payments] == [700, 700]  # stored as sent, nothing refused
    # it describes the document: a reversed payment takes its tip out of the sum
    fixed = edit(b, 30, payments=with_payment(b, uid(6, 1, 2), reversal=reversal(30)))
    assert conflict_after(base, a, b, fixed) == []


def test_tips_exactly_at_the_total_of_a_check_are_not_flagged() -> None:
    base = order([line(1)])
    total = base.checks[0].totals.total
    a = edit(base, 10, payments=[payment(1, 500, t=10, device=1, tip=total)])
    assert conflict_after(base, a) == []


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
    """The cashier counted the drawer at second 100. Cash the count could not have had is
    late: taken on another device, or taken after the close."""
    counted = shift(t=100, close=shift_close(100), id=SHIFT)  # the shift of device 0
    closed = replace(CTX, closed_shifts={SHIFT: counted})
    base = order([line(1)])
    elsewhere = edit(base, 10, payments=[payment(1, 1000, t=10, device=2)])
    assert flags_of(elsewhere, closed) == [SyncFlag.shift_closed]
    assert flags_of(elsewhere, closed, stored=base) == [SyncFlag.shift_closed]
    afterwards = edit(base, 150, payments=[payment(1, 1000, t=150)])
    assert flags_of(afterwards, closed) == [SyncFlag.shift_closed]
    # it happened: the flag stays on the order through later pushes
    late = merge_order(base, elsewhere, closed).document
    assert flags_of(edit(elsewhere, 20, note="Listo"), CTX, stored=late) == [SyncFlag.shift_closed]
    # a payment the server already had when the shift closed is not late
    stored = merge_order(base, elsewhere, CTX).document
    assert flags_of(edit(elsewhere, 20, note="Listo"), closed, stored=stored) == []
    # a payment of another shift is not late either
    other = edit(base, 10, payments=[payment(1, 1000, t=10, device=2, shift_id=uid(8, 9))])
    assert flags_of(other, closed) == []


def test_a_shift_closed_offline_can_arrive_before_its_own_payments() -> None:
    """A drawer opened and closed with no network, with more payments than one push carries.
    Whatever order the pushes come in, what the shift's own device took before it closed was
    in the drawer it counted: none of it is late."""
    counted = shift(t=100, close=shift_close(100), id=SHIFT)
    closed = replace(CTX, closed_shifts={SHIFT: counted})
    own = order([line(1)], payments=[payment(1, 600, t=10), payment(2, 400, t=100)])
    assert flags_of(own, closed) == []
    assert merge_cash_movement(None, cash(1, shift_id=SHIFT, t=99), closed).result.flags == []
    # through a whole push: the closed shift first, the orders paid in it in later pushes
    server = store(StoredDocuments(), push(counted))
    later = merge_push(push(own, cash(1, shift_id=SHIFT, t=50)), server, CTX)
    assert [r.flags for r in later.results] == [[], []]
    # and a payment for a shift the server has never seen is taken without a word
    unknown = order([line(1)], payments=[payment(1, 1000, t=10, shift_id=uid(8, 77))])
    assert merge_push(push(unknown), StoredDocuments(), CTX).results[0].flags == []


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

    def kept(document: p.Shift | None) -> p.Shift | None:
        """The shift without what it received (since v0.8: test_shift_values.py)."""
        return None if document is None else document.model_copy(update={"received": []})

    stored = merge_shift(None, opened, CTX)
    assert stored.result.outcome is PushOutcome.applied and kept(stored.document) == opened
    closed = merge_shift(stored.document, first, CTX)
    assert closed.result.outcome is PushOutcome.merged and kept(closed.document) == first
    late = merge_shift(closed.document, second, CTX)
    assert late.document is not None and late.document.close == first.close
    assert late.document.updated_at == at(20)
    # of two closes the earliest stands, whichever arrives first
    other_way = merge_shift(merge_shift(stored.document, second, CTX).document, first, CTX)
    assert kept(other_way.document) == kept(late.document)
    # a device that still holds it open does not reopen it
    stale = merge_shift(closed.document, shift(t=30), CTX)
    assert stale.document is not None and stale.document.status is p.ShiftStatus.closed


def test_a_shifts_opening_is_fixed_at_creation() -> None:
    # another opening is not taken, and since v0.8 (#293) it is flagged: test_shift_conflict.py
    opened = shift()
    changed = shift(t=10, opening_float=1, opened_by=WAITER, business_date=dt.date(2020, 1, 1))
    merged = merge_shift(opened, changed, CTX)
    assert merged.document is not None
    assert merged.document.model_copy(update={"received": []}) == opened.model_copy(
        update={"updated_at": at(10), "flags": [SyncFlag.sync_conflict]}
    )


def test_pushing_the_same_shift_twice_changes_nothing() -> None:
    closed = shift(t=10, close=shift_close(10))
    first = merge_shift(None, closed, CTX)
    again = merge_shift(first.document, closed, CTX)
    assert again.result.outcome is PushOutcome.unchanged and again.document == first.document
    assert (again.result.entity, again.result.id) == (PushEntity.shift, closed.id)


def test_flags_of_a_shift() -> None:
    # someone the server does not know holds no permission either (TM-162: pos.shift)
    stranger = [SyncFlag.unknown_staff, SyncFlag.permission_missing]
    assert merge_shift(None, shift(opened_by=STRANGER), KNOWS).result.flags == stranger
    closed_by_stranger = shift(t=10, close=shift_close(10, by=STRANGER))
    merged = merge_shift(shift(), closed_by_stranger, KNOWS)
    assert merged.result.flags == stranger
    assert merged.document is not None and merged.document.flags == stranger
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
        SyncFlag.unknown_staff,
        SyncFlag.permission_missing,  # TM-162: pos.cash_movement, and nobody authorized it
    ]
    assert merge_cash_movement(None, cash(1, authorized_by=STRANGER), KNOWS).result.flags == [
        SyncFlag.unknown_staff
    ]
    counted = shift(t=5, close=shift_close(5))
    closed = replace(KNOWS, closed_shifts={counted.id: counted})
    late_one = merge_cash_movement(None, cash(1, t=9), closed)  # after the count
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


def push(
    *documents: p.Order | p.Shift | p.CashMovement,
    location_id: UUID = LOC,
    device_id: UUID | None = None,
    pin_sessions: list[p.PinSession] | None = None,
) -> PushRequest:
    return PushRequest(
        device_id=device_id or uid(0, 20),
        location_id=location_id,
        sent_at=at(0),
        pin_sessions=as_json(pin_sessions or []),
        orders=as_json(x for x in documents if isinstance(x, p.Order)),
        shifts=as_json(x for x in documents if isinstance(x, p.Shift)),
        cash_movements=as_json(x for x in documents if isinstance(x, p.CashMovement)),
    )


def store(stored: StoredDocuments, request: PushRequest, ctx: PushContext = CTX) -> StoredDocuments:
    """What a server would do with the answer: write the documents that changed."""
    merged = merge_push(request, stored, ctx)
    return StoredDocuments(
        orders={**stored.orders, **{x.id: x for x in merged.orders}},
        shifts={**stored.shifts, **{x.id: x for x in merged.shifts}},
        cash_movements={**stored.cash_movements, **{x.id: x for x in merged.cash_movements}},
        pin_sessions={**stored.pin_sessions, **{x.id: x for x in merged.pin_sessions}},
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


def _broken(document: p.Order | p.Shift | p.CashMovement | p.PinSession) -> dict[str, Any]:
    """The document as a device would send it, with one field the models refuse."""
    raw = document.model_dump(mode="json")
    raw["surprise"] = "Juan Pérez"  # an unknown field; its value is never echoed
    return raw


def test_one_document_that_fails_the_models_does_not_drop_the_rest() -> None:
    good, bad = order([line(1)]), order([line(1)], id=uid(9, 2))
    raw = PushRequest.model_validate(
        push(good, shift(), cash(1)).model_dump(mode="json")
        | {
            "orders": [good.model_dump(mode="json"), _broken(bad)],
            "cash_movements": [_broken(cash(1)), cash(2).model_dump(mode="json")],
        }
    )
    merged = merge_push(raw, StoredDocuments(), CTX)
    assert [(r.entity, r.id, r.outcome, r.code) for r in merged.results] == [
        (PushEntity.shift, uid(8, 1), PushOutcome.applied, None),
        (PushEntity.order, good.id, PushOutcome.applied, None),
        (PushEntity.order, bad.id, PushOutcome.rejected, PushRejection.invalid),
        (PushEntity.cash_movement, uid(5, 1), PushOutcome.rejected, PushRejection.invalid),
        (PushEntity.cash_movement, uid(5, 2), PushOutcome.applied, None),
    ]
    assert [x.id for x in merged.orders] == [good.id]
    assert [x.id for x in merged.cash_movements] == [uid(5, 2)]
    rejected = [r for r in merged.results if r.code is PushRejection.invalid]
    assert all(r.message and "surprise" in r.message for r in rejected)
    assert not any("Juan" in (r.message or "") for r in merged.results)
    # the same push again answers the same: the good ones are now unchanged
    held = store(StoredDocuments(), raw)
    again = merge_push(raw, held, CTX)
    assert [r.outcome for r in again.results] == [
        PushOutcome.unchanged,
        PushOutcome.unchanged,
        PushOutcome.rejected,
        PushOutcome.rejected,
        PushOutcome.unchanged,
    ]


def test_a_pin_session_that_fails_the_models_leaves_its_work_unverified() -> None:
    ana = pin_session(1, WAITER, t=0)
    mine = order([line(1, by=WAITER)], events=[event(1, "opened", by=WAITER)])
    request = PushRequest.model_validate(
        push_with([], mine).model_dump(mode="json") | {"pin_sessions": [_broken(ana)]}
    )
    merged = merge_push(request, StoredDocuments(), CHECKED)
    assert [(r.entity, r.outcome, r.code, r.flags) for r in merged.results] == [
        (PushEntity.pin_session, PushOutcome.rejected, PushRejection.invalid, []),
        (PushEntity.order, PushOutcome.applied, None, [SyncFlag.identity_unverified]),
    ]
    assert merged.pin_sessions == []


def test_a_push_for_another_location_names_even_its_broken_documents() -> None:
    raw = PushRequest.model_validate(
        push(location_id=OTHER_LOC).model_dump(mode="json") | {"orders": [_broken(order([]))]}
    )
    (result,) = merge_push(raw, StoredDocuments(), CTX).results
    assert (result.entity, result.code) == (PushEntity.order, PushRejection.wrong_location)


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
    assert [x.price for x in second.orders[0].lines] == [1000, 2800, 5500]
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
    other_device = payment(1, 1000, t=10, device=2, shift_id=closing.id)
    paid = order([line(1)], payments=[other_device])
    together = merge_push(push(closing, paid, cash(1, t=30)), StoredDocuments(), CTX)
    assert [r.flags for r in together.results] == [[], [], []]
    # but once the server holds the shift as closed, a payment of another device and a
    # movement written after the count are late
    server = store(StoredDocuments(), push(closing))
    late = merge_push(push(paid, cash(1, t=30)), server, CTX)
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
    both = [mine, other]
    assert expected_cash_of(mine, [paid], movements, shifts=both) == expected
    assert expected_cash_of(other, [paid], movements, shifts=both) == 150000 + 5000 - 99999
    assert expected_cash_of(mine, [], [], shifts=both) == 150000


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


# Cancelling, void counts and rejection codes ---------------------------------------------------


def test_cancelling_an_order_nothing_came_of_needs_no_permission() -> None:
    gone = [event(1, "cancelled", by=WAITER)]
    cancelled: dict[str, Any] = {
        "status": p.OrderStatus.cancelled,
        "cancelled_at": T0,
        "events": gone,
    }
    empty = order([], **cancelled)
    assert flags_of(empty) == []
    unsent = order([line(1), line(2, t=1)], **cancelled)
    assert flags_of(unsent) == []  # nothing reached a station, nobody paid
    one = order([line(1)])
    sent = edit(one, 1, lines=with_line(one, L1, sent_at=at(1)), **cancelled)
    assert flags_of(sent) == [SyncFlag.permission_missing]
    paid = edit(
        one, 1, payments=[payment(1, 100).model_copy(update={"reversal": reversal(by=MANAGER)})]
    )
    assert flags_of(edit(paid, 2, **cancelled)) == [SyncFlag.permission_missing]
    by_manager = [event(1, "cancelled", by=WAITER, authorized_by=MANAGER, cycle=0)]
    assert flags_of(edit(sent, 3, events=by_manager)) == []


def test_the_voids_a_report_counts_are_the_ones_a_station_received() -> None:
    base = order([line(1, 1000), line(2, 700, t=1), line(3, 300, t=2)])
    lines = with_line(base, L1, sent_at=at(5), void=void(9, by=MANAGER))  # cooked, then voided
    half = edit(base, 9, lines=lines)
    lines = with_line(half, uid(2, 2), void=void(9))  # taken back before it was sent
    taken_back = edit(half, 9, lines=lines)
    new = line(1, 300, "2", t=10, device=1).model_copy(update={"replaces_line_id": uid(2, 3)})
    replaced = edit(taken_back, 10, lines=[*taken_back.lines, new])  # line 3 was replaced
    assert kitchen_voids([replaced]) == (1, 1000)
    assert kitchen_voids([base]) == (0, 0)


def test_a_rejected_document_says_why_in_a_code() -> None:
    foreign = merge_order(None, order([line(1)], location_id=OTHER_LOC), CTX).result
    assert (foreign.outcome, foreign.code) == (PushOutcome.rejected, PushRejection.wrong_location)
    absurd = order([line(1)]).model_copy(
        update={"lines": [line(1, 2**53 - 1, "999999999999")], "updated_at": at(1)}
    )
    too_much = merge_order(None, absurd, CTX).result
    assert (too_much.outcome, too_much.code) == (PushOutcome.rejected, PushRejection.out_of_range)
    assert foreign.message and too_much.message
    taken = merge_order(None, order([line(1)]), CTX).result
    assert taken.code is None and taken.message is None
    whole = merge_push(
        push(order([line(1)]), shift(), location_id=OTHER_LOC), StoredDocuments(), CTX
    )
    assert {r.code for r in whole.results} == {PushRejection.wrong_location}
    elsewhere = merge_cash_movement(None, cash(1), CTX, shift(location_id=OTHER_LOC)).result
    assert elsewhere.code is PushRejection.wrong_location


# Who did it -----------------------------------------------------------------------------------

CHECKED = replace(CTX, device_id=DEVICE0, proof_keys=PROOF_KEYS)
"""A server that knows the device that pushes and can check PIN proofs made on it."""


def checked(*documents: Any, stored: StoredDocuments | None = None) -> list[list[SyncFlag]]:
    """The flags of each result of one push from device 0."""
    merged = merge_push(push(*documents), stored or StoredDocuments(), CHECKED)
    assert all(r.outcome is not PushOutcome.rejected for r in merged.results)
    return [r.flags for r in merged.results]


def push_with(sessions: list[p.PinSession], *documents: Any) -> PushRequest:
    return push(*documents, device_id=DEVICE0, pin_sessions=sessions)


def test_work_is_verified_by_the_pin_session_it_was_done_in() -> None:
    """Ana typed her PIN on device 0 at second 0 and opened an order. The device could only
    make the proof of that session when the PIN was typed; the server checks it when the
    push arrives, however much later."""
    ana = pin_session(1, WAITER, t=0)
    mine = order([line(1, by=WAITER)], events=[event(1, "opened", by=WAITER)])
    merged = merge_push(push_with([ana], mine), StoredDocuments(), CHECKED)
    assert [(r.entity, r.outcome, r.flags) for r in merged.results] == [
        (PushEntity.pin_session, PushOutcome.applied, []),
        (PushEntity.order, PushOutcome.applied, []),
    ]
    assert merged.pin_sessions == [ana]
    # the same order with no session behind it is stored all the same, and flagged
    alone = merge_push(push_with([], mine), StoredDocuments(), CHECKED)
    assert [(r.outcome, r.flags) for r in alone.results] == [
        (PushOutcome.applied, [SyncFlag.identity_unverified])
    ]
    assert alone.orders[0].flags == [SyncFlag.identity_unverified]
    # a session the server already holds stands behind work pushed later
    server = StoredDocuments(pin_sessions={ana.id: ana})
    assert merge_push(push_with([], mine), server, CHECKED).results[0].flags == []
    # a server told not to check PIN proofs checks nobody
    assert merge_push(push_with([], mine), StoredDocuments(), CTX).results[0].flags == []


def test_the_server_always_says_which_device_pushes_and_how_it_checks_pins() -> None:
    """Nothing is left to a default: a server that forgot to pass the token's device or the
    proof keys would take the device at its word and every PIN session as proven (#271). Not
    checking PIN proofs is said out loud, with `UNCHECKED`."""
    with pytest.raises(TypeError):
        PushContext(location_id=LOC)  # type: ignore[call-arg]
    with pytest.raises(TypeError, match="device_id"):
        PushContext(location_id=LOC, device_id=None, proof_keys=PROOF_KEYS)  # type: ignore[arg-type]
    with pytest.raises(TypeError, match="proof_keys"):
        PushContext(location_id=LOC, device_id=DEVICE0, proof_keys=None)  # type: ignore[arg-type]
    # the device is the token's, never the push's: even without PIN checks, a push that names
    # another device is refused whole, and so is a PIN session of another device
    other = merge_push(push(order([line(1)]), device_id=uid(0, 21)), StoredDocuments(), CTX)
    assert {r.code for r in other.results} == {PushRejection.wrong_device}
    elsewhere = pin_session(2, WAITER, t=0, device_id=uid(0, 21))
    refused = merge_push(push_with([elsewhere]), StoredDocuments(), CTX).results[0]
    assert (refused.outcome, refused.code) == (PushOutcome.rejected, PushRejection.wrong_device)


def test_a_pin_session_covers_its_person_its_device_and_its_hours() -> None:
    ana = pin_session(1, WAITER, t=0)
    held = StoredDocuments(pin_sessions={ana.id: ana})

    def flags(document: p.Order, ctx: PushContext = CHECKED) -> list[SyncFlag]:
        return merge_push(push_with([], document), held, ctx).results[0].flags

    assert flags(order([line(1)])) == []
    # someone else's name on the work
    assert flags(order([line(1, by=MANAGER)])) == [SyncFlag.identity_unverified]
    # before she typed her PIN, and long after
    assert flags(order([line(1, t=-1)])) == [SyncFlag.identity_unverified]
    twelve_hours = 12 * 3600
    assert flags(order([line(1, t=twelve_hours)])) == []
    assert flags(order([line(1, t=twelve_hours + 1)])) == [SyncFlag.identity_unverified]
    short = replace(CHECKED, pin_session_max=dt.timedelta(minutes=5))
    assert flags(order([line(1, t=301)]), short) == [SyncFlag.identity_unverified]
    # the same session does not count on another device
    other = replace(CHECKED, device_id=uid(0, 21))
    pushed = push_with([], order([line(1)])).model_copy(update={"device_id": uid(0, 21)})
    assert merge_push(pushed, held, other).results[0].flags == [SyncFlag.identity_unverified]


def test_a_pin_session_with_a_wrong_proof_stands_behind_nothing() -> None:
    real = pin_session(1, WAITER, t=0)
    as_manager = real.model_copy(update={"staff_id": MANAGER})  # the proof was made for Ana
    moved = real.model_copy(update={"started_at": at(500)})  # and for second 0
    made_up = real.model_copy(update={"proof": "A" * 43 + "="})
    for forged in (as_manager, moved, made_up):
        who = forged.staff_id
        mine = order([line(1, by=who, t=600)], opened_by=who, assigned_to=who, opened_at=at(600))
        merged = merge_push(push_with([forged], mine), StoredDocuments(), CHECKED)
        assert [(r.outcome, r.flags) for r in merged.results] == [
            (PushOutcome.applied, [SyncFlag.identity_unverified]),
            (PushOutcome.applied, [SyncFlag.identity_unverified]),
        ], forged
        assert merged.pin_sessions[0].flags == [SyncFlag.identity_unverified]
    # a session of another device than the one pushing is not taken at all
    elsewhere = pin_session(2, WAITER, t=0, device_id=uid(0, 21))
    refused = merge_push(push_with([elsewhere]), StoredDocuments(), CHECKED).results[0]
    assert (refused.outcome, refused.code) == (PushOutcome.rejected, PushRejection.wrong_device)
    # pushed twice, a session is there once and answers the same
    held = store(StoredDocuments(), push_with([real]), CHECKED)
    again = merge_push(push_with([real]), held, CHECKED)
    assert again.results[0].outcome is PushOutcome.unchanged and again.pin_sessions == []


def test_an_authorization_is_proven_for_the_one_thing_it_allowed() -> None:
    """Ana is in. A manager types their PIN to allow one void. The proof is for that line, at
    that instant, on that device: it cannot be reused for anything else."""
    ana = pin_session(1, WAITER, t=0)
    held = StoredDocuments(pin_sessions={ana.id: ana})
    base = order([line(1), line(2, t=1)])
    sent = edit(base, 5, lines=[x.model_copy(update={"sent_at": at(5)}) for x in base.lines])
    held = store(held, push_with([], sent), CHECKED)

    def voided(line_id: UUID, proof: str | None, by: UUID = MANAGER) -> list[SyncFlag]:
        allowed = void(9, by=WAITER, authorized_by=by).model_copy(
            update={"authorization_proof": proof}
        )
        pushed = edit(sent, 9, lines=with_line(sent, line_id, void=allowed))
        return merge_push(push_with([], pushed), held, CHECKED).results[0].flags

    good = authorization(MANAGER, "void", L1, t=9)
    assert voided(L1, good) == []
    assert voided(L1, None) == [SyncFlag.identity_unverified]  # a name with nothing behind it
    assert voided(uid(2, 2), good) == [SyncFlag.identity_unverified]  # another line
    assert voided(L1, authorization(MANAGER, "void", L1, t=8)) == [SyncFlag.identity_unverified]
    assert voided(L1, authorization(MANAGER, "line_discount", L1, t=9, allowed=discount())) == [
        SyncFlag.identity_unverified
    ]
    assert voided(L1, authorization(CASHIER, "void", L1, t=9)) == [SyncFlag.identity_unverified]
    other_device = authorization(MANAGER, "void", L1, t=9, device_id=uid(0, 21))
    assert voided(L1, other_device) == [SyncFlag.identity_unverified]


def test_every_kind_of_authorization_has_its_own_subject() -> None:
    ana, beto = pin_session(1, WAITER, t=0), pin_session(2, CASHIER, t=0)
    held = StoredDocuments(pin_sessions={ana.id: ana, beto.id: beto})
    base = order([line(1)], payments=[payment(1, 100)])
    held = store(held, push_with([], base), CHECKED)

    def allowed(subject: str, subject_id: UUID) -> dict[str, Any]:
        proof = authorization(
            MANAGER,
            subject,
            subject_id,
            t=9,
            allowed=off,
            event_kind="reopened",
            order_id=base.id,
            cycle=1,
        )
        return {"authorized_by": MANAGER, "authorization_proof": proof}

    off = discount(t=9, by=WAITER)
    back = reversal(9, by=WAITER)
    reopened = event(5, "reopened", t=9, by=WAITER, cycle=1)
    Change = Callable[[dict[str, Any]], dict[str, Any]]
    cases: list[tuple[str, UUID, Change]] = [
        ("order_discount", base.id, lambda more: {"discount": off.model_copy(update=more)}),
        (
            "line_discount",
            L1,
            lambda more: {"lines": with_line(base, L1, t=9, discount=off.model_copy(update=more))},
        ),
        (
            "reversal",
            P1,
            lambda more: {
                "payments": with_payment(base, P1, reversal=back.model_copy(update=more))
            },
        ),
        ("event", reopened.id, lambda more: {"events": [reopened.model_copy(update=more)]}),
    ]
    for subject, subject_id, change in cases:
        good = edit(base, 9, **change(allowed(subject, subject_id)))
        assert merge_push(push_with([], good), held, CHECKED).results[0].flags == [], subject
        bare = edit(base, 9, **change({"authorized_by": MANAGER}))
        assert merge_push(push_with([], bare), held, CHECKED).results[0].flags == [
            SyncFlag.identity_unverified
        ], subject
    movement = cash(1, t=9, authorized_by=MANAGER)
    proven = movement.model_copy(
        update={
            "authorization_proof": authorization(
                MANAGER, "cash_movement", movement.id, t=9, movement=movement
            )
        }
    )
    assert merge_cash_movement(
        None, movement, replace(CHECKED, pin_sessions=[beto])
    ).result.flags == [SyncFlag.identity_unverified]
    assert (
        merge_cash_movement(None, proven, replace(CHECKED, pin_sessions=[beto])).result.flags == []
    )


def test_a_cash_movement_proof_signs_its_kind_and_amount_1030() -> None:
    """#1030 (proposed): a proof for one amount or kind allows no other, and the old v1 proof
    (signing neither) from a tablet not yet updated is kept but held, never refused."""
    beto = pin_session(1, CASHIER, t=0)
    ctx = replace(CHECKED, pin_sessions=[beto])
    movement = cash(1, t=9, authorized_by=MANAGER)

    def flags(sent: p.CashMovement, proof: str) -> list[SyncFlag]:
        sent = sent.model_copy(update={"authorization_proof": proof})
        merged = merge_cash_movement(None, sent, ctx)
        assert merged.document is not None  # stored, never refused
        return merged.result.flags

    good = authorization(MANAGER, "cash_movement", movement.id, t=9, movement=movement)
    assert flags(movement, good) == []
    v1 = authorization(MANAGER, "cash_movement", movement.id, t=9, v1=True)
    assert flags(movement, v1) == [SyncFlag.identity_unverified]
    bigger = movement.model_copy(update={"amount": 450_000})
    assert flags(bigger, good) == [SyncFlag.identity_unverified]
    other_kind = movement.model_copy(update={"kind": p.CashMovementKind.withdrawal})
    assert flags(other_kind, good) == [SyncFlag.identity_unverified]


def test_only_what_is_new_to_the_server_is_asked_for() -> None:
    """A device pushes whole documents, with what other devices wrote in them. Those answered
    for it when they pushed: it is not asked again, and not of this device."""
    ana = pin_session(1, WAITER, t=0)
    held = StoredDocuments(pin_sessions={ana.id: ana})
    # written on another device
    theirs = order([line(1, by=MANAGER)], opened_by=MANAGER, assigned_to=MANAGER)
    held = replace(held, orders={theirs.id: theirs})
    mine = edit(theirs, 10, lines=[*theirs.lines, line(2, t=10, by=WAITER)])
    assert merge_push(push_with([], mine), held, CHECKED).results[0].flags == []
    # and the flag, once raised, stays: it says what the server knew when the work arrived
    unproven = merge_push(push_with([], theirs), StoredDocuments(), CHECKED).orders[0]
    assert unproven.flags == [SyncFlag.identity_unverified]
    later = merge_order(unproven, edit(unproven, 20, note="Listo"), CTX)
    assert later.result.flags == [SyncFlag.identity_unverified]


def test_a_shift_and_a_cash_movement_are_asked_for_their_people_too() -> None:
    beto = pin_session(1, CASHIER, t=0)
    opened = shift(t=1, opened_at=at(1))
    assert checked(opened) == [[SyncFlag.identity_unverified]]
    held = StoredDocuments(pin_sessions={beto.id: beto})
    assert checked(opened, cash(1, t=2), stored=held) == [[], []]
    held = store(held, push_with([], opened), CHECKED)
    by_stranger = shift(t=50, opened_at=at(1), close=shift_close(50, by=MANAGER))
    assert checked(by_stranger, stored=held) == [[SyncFlag.identity_unverified]]
    by_beto = shift(t=50, opened_at=at(1), close=shift_close(50))
    assert checked(by_beto, stored=held) == [[]]
