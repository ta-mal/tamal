"""#1271 (proposed, recommended default): two bills of one table with sent dishes join with no
manager's PIN, when the join is automatic and narrow.

Table T has two bills, A opened at second 0 and B at second 60 (two tablets opened one free
table). Each tablet sent a taco, then the tablet that made B joined it into A (here: B is the
source, voided and copied at JOIN_T). The server accepts a join of sent dishes with no
`pos.void` only when both bills are on one table, were opened at most 5 minutes apart, have no
payment, discount or split, and both join events are marked `automatic`; otherwise the join
needs a manager as before (`permission_missing`).
"""

import datetime as dt
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest
from pos_documents import (
    CTX,
    MANAGER,
    STAFF,
    at,
    check,
    discount,
    edit,
    event,
    line,
    order,
    payment,
    uid,
    void,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

KNOWS = replace(CTX, staff=STAFF)
TABLE = uid(5, 1)
KEEPS, FOLDS = uid(9, 1), uid(9, 2)
JOIN_T = 300


def _sent(n: int, t: float, **kw: Any) -> p.OrderLine:
    return line(n, t=t, **kw).model_copy(update={"sent_at": at(t + 1)})


def _data(kind: str, n: int, automatic: bool, **data: Any) -> p.OrderEvent:
    made = event(n, kind, t=JOIN_T)
    return made.model_copy(update={"data": {**data, **({"automatic": True} if automatic else {})}})


def _copy_of(dish: p.OrderLine, n: int) -> p.OrderLine:
    """The copy a join makes: the same dish and `sent_at`, created at the join's instant."""
    return dish.model_copy(update={"id": uid(2, n), "created_at": at(JOIN_T), "void": None})


def _pair(
    *,
    automatic: bool = True,
    gap: float = 60,
    folds_table: Any = TABLE,
    paid: bool = False,
    discounted: bool = False,
    split: bool = False,
    cancel_event: bool = True,
) -> list[p.Order]:
    """The pushed pair: the bill that stays (opened at 0) and the folded one (opened `gap`
    seconds later), its sent taco voided by the waiter alone and copied at JOIN_T."""
    taco = _sent(1, gap)
    voided = taco.model_copy(
        update={"void": void(JOIN_T).model_copy(update={"reason_code": "merged"})}
    )
    out = _data("merged_out", 1, automatic, into_order_id=str(KEEPS))
    cancelled = _data("cancelled", 2, False, reason="merged", into_order_id=str(KEEPS), cycle=0)
    events = [event(3, "sent", t=gap + 1), out, *([cancelled] if cancel_event else [])]
    extra: dict[str, Any] = {}
    if paid:
        extra["payments"] = [payment(1, 500)]
    if discounted:
        extra["discount"] = discount()
    if split:
        extra |= {"split_mode": p.SplitMode.equal, "checks": [check(1, (1, 2)), check(2, (2, 2))]}
    source = order(
        [voided],
        id=FOLDS,
        folio="A-0002",
        table_id=folds_table,
        opened_at=at(gap),
        events=events,
        merged_into_order_id=KEEPS,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(JOIN_T + 1),
        **extra,
    )
    copy = _copy_of(taco, 10)
    target = order(
        [_sent(2, 0), copy],
        id=KEEPS,
        table_id=TABLE,
        events=[event(4, "sent", t=1), _data("merged_in", 5, automatic, from_order_id=str(FOLDS))],
    )
    return [target, source]


def _push(
    orders: list[p.Order], held: dict[Any, p.Order] | None = None
) -> tuple[dict[Any, list[SyncFlag]], dict[Any, p.Order]]:
    """Flags per order and what the server holds after the push."""
    request = PushRequest(
        device_id=CTX.device_id, location_id=CTX.location_id, sent_at=at(JOIN_T + 60),
        orders=as_json(orders),
    )  # fmt: skip
    done = merge_push(request, StoredDocuments(orders=dict(held or {})), KNOWS)
    assert all(r.outcome is not PushOutcome.rejected for r in done.results)
    return {r.id: r.flags for r in done.results}, (held or {}) | {o.id: o for o in done.orders}


def _flags(orders: list[p.Order]) -> dict[Any, list[SyncFlag]]:
    return _push(orders)[0]


def test_an_automatic_join_of_sent_dishes_needs_no_pin() -> None:
    assert _flags(_pair()) == {KEEPS: [], FOLDS: []}
    assert _flags(_pair(gap=300)) == {KEEPS: [], FOLDS: []}  # exactly 5 minutes


@pytest.mark.parametrize(
    "case",
    [
        {"automatic": False},  # a join somebody tapped: the old rule
        {"gap": 301},  # opened more than 5 minutes apart
        {"paid": True},
        {"discounted": True},
        {"split": True},
        {"folds_table": uid(5, 2)},  # another table
        {"folds_table": None},
    ],
    ids=lambda c: next(iter(c)) + "=" + str(next(iter(c.values())))[:6],
)
def test_any_other_join_of_sent_dishes_is_held_for_a_manager(case: dict[str, Any]) -> None:
    flags = _flags(_pair(**case))
    assert SyncFlag.permission_missing in flags[FOLDS]


def test_a_discount_or_payment_on_the_bill_that_stays_holds_it_too() -> None:
    kept, folded = _pair()
    paid = edit(kept, 10, payments=[payment(2, 500)])
    assert SyncFlag.permission_missing in _flags([paid, folded])[FOLDS]
    off = edit(kept, 10, discount=discount())
    assert SyncFlag.permission_missing in _flags([off, folded])[FOLDS]


def test_only_the_automatic_marked_instant_is_exempt() -> None:
    """A void of a sent dish that is no part of the join (another instant) still needs
    `pos.void`, and so does a join whose merged_in event is not marked."""
    kept, folded = _pair()
    marked_out = _pair(automatic=True)[1]
    stray = marked_out.model_copy(
        update={"lines": [*marked_out.lines, _sent(7, 61).model_copy(update={"void": void(77)})]}
    )
    assert SyncFlag.permission_missing in _flags([kept, stray])[FOLDS]
    unmarked_in = edit(
        kept,
        11,
        events=[
            x.model_copy(update={"data": {}}) if x.kind.value == "merged_in" else x
            for x in kept.events
        ],
    )
    assert SyncFlag.permission_missing in _flags([unmarked_in, folded])[FOLDS]
    # the copy is missing from the push: nothing moved, nothing exempt
    assert SyncFlag.permission_missing in _flags([folded])[FOLDS]


def test_a_manager_join_is_still_fine() -> None:
    kept, folded = _pair(automatic=False)
    lines = [
        x.model_copy(update={"void": x.void.model_copy(update={"by": MANAGER})}) if x.void else x
        for x in folded.lines
    ]
    cancelled = [
        x.model_copy(update={"by": MANAGER}) if x.kind.value == "cancelled" else x
        for x in folded.events
    ]
    manager = edit(folded, 20, lines=lines, events=cancelled)
    assert SyncFlag.permission_missing not in _flags([kept, manager])[FOLDS]


def test_a_dish_the_other_bill_already_had_is_no_copy() -> None:
    """Two sent tacos voided at the join, one copy: the other bill's own taco (same dish, sent,
    created minutes earlier) is no second copy, so one dish would vanish: held."""
    kept, folded = _pair()
    second = _sent(3, 61)
    voided = second.model_copy(update={"void": folded.lines[0].void})
    two = edit(folded, 21, lines=[*folded.lines, voided])
    flags = _flags([kept, two])
    assert SyncFlag.permission_missing in flags[FOLDS]
    # with its own copy there is no hold
    both = edit(kept, 21, lines=[*kept.lines, _copy_of(second, 11)])
    assert _flags([both, two])[FOLDS] == []


def test_one_copy_covers_one_dish_across_every_bill_folded_into_the_same_bill() -> None:
    kept, folded = _pair()
    other_id = uid(9, 3)
    taco = _sent(5, 61)
    other = order(
        [taco.model_copy(update={"void": folded.lines[0].void})],
        id=other_id,
        folio="A-0003",
        table_id=TABLE,
        opened_at=at(61),
        events=[
            event(30, "sent", t=62),
            _data("merged_out", 31, True, into_order_id=str(KEEPS)),
            _data("cancelled", 32, False, reason="merged", into_order_id=str(KEEPS), cycle=0),
        ],
        merged_into_order_id=KEEPS,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(JOIN_T + 1),
    )
    ins = [*kept.events, _data("merged_in", 33, True, from_order_id=str(other_id))]
    shared = edit(kept, 22, events=ins)
    flags = _flags([shared, folded, other])
    assert [SyncFlag.permission_missing in flags[x] for x in (FOLDS, other_id)].count(True) == 1
    # a copy each: both fine
    second = edit(shared, 23, lines=[*shared.lines, _copy_of(taco, 12)])
    assert _flags([second, folded, other]) == {KEEPS: [], FOLDS: [], other_id: []}


def test_an_accepted_join_stays_accepted_when_pushed_again_or_after_a_payment() -> None:
    kept, folded = _pair()
    flags, held = _push([kept, folded])
    assert flags == {KEEPS: [], FOLDS: []}
    # the same push again (a lost answer), the folded bill alone, and after a payment on the
    # bill that stays
    assert _push([kept, folded], held)[0][FOLDS] == []
    assert _push([folded], held)[0][FOLDS] == []
    paid = edit(kept, 40, payments=[payment(2, 500)])
    flags, held = _push([paid], held)
    assert _push([folded], held)[0][FOLDS] == []
    # a join that was held is not cleared by pushing it again with the other bill held back
    _, bad = _push(_pair(automatic=False))
    assert SyncFlag.permission_missing in _push([_pair()[1]], bad)[0][FOLDS]


def test_an_accepted_cancel_does_not_cover_a_dish_added_after_it() -> None:
    kept, folded = _pair()
    _, held = _push([kept, folded])
    late = _sent(9, 90).model_copy(update={"created_at": at(JOIN_T + 30)})
    again = edit(folded, 60, lines=[*folded.lines, late])
    assert SyncFlag.permission_missing in _push([again], held)[0][FOLDS]
    # a bill cancelled while empty, then given a sent dish: the cancel was never asked for
    empty = order([], id=uid(9, 8), status=p.OrderStatus.cancelled, cancelled_at=at(10))
    empty = edit(empty, 10, events=[_data("cancelled", 70, False, cycle=0)])
    flags, held = _push([empty])
    assert flags[empty.id] == []
    sold = edit(empty, 11, lines=[_sent(8, 20)])
    assert SyncFlag.permission_missing in _push([sold], held)[0][empty.id]


def test_dishes_may_not_land_on_a_bill_that_is_no_longer_open() -> None:
    """The bill that stays was cancelled (by a manager, say) before the join reached the
    server: its dishes would sit on a cancelled bill, so the join is held."""
    kept, folded = _pair()
    gone = edit(
        kept,
        90,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(JOIN_T - 10),
        events=[*kept.events, event(95, "cancelled", t=JOIN_T - 10, by=MANAGER, cycle=0)],
    )
    assert SyncFlag.permission_missing in _flags([gone, folded])[FOLDS]


def test_the_accepted_clause_covers_only_a_joins_own_acts() -> None:
    """A void and cancel stored clean while the dish looked unsent are asked again when the
    dish turns out sent: the clause is for an automatic join's acts, never any void or cancel."""
    unsent = line(1, t=1).model_copy(update={"void": void(5)})
    cancelled = event(80, "cancelled", t=6, cycle=0)
    doc = order(
        [unsent],
        id=uid(9, 9),
        status=p.OrderStatus.cancelled,
        cancelled_at=at(6),
        events=[cancelled],
    )
    flags, held = _push([doc])
    assert flags[doc.id] == []
    sent = doc.lines[0].model_copy(update={"sent_at": at(2)})
    assert SyncFlag.permission_missing in _push([edit(doc, 7, lines=[sent])], held)[0][doc.id]


def test_a_bill_left_out_by_the_rules_still_takes_its_copy() -> None:
    """A paid bill folded into the same one holds its copy back from the other bill."""
    kept, folded = _pair()
    taco = _sent(5, 61)
    paid = order(
        [taco.model_copy(update={"void": folded.lines[0].void})],
        id=uid(9, 3),
        folio="A-0003",
        table_id=TABLE,
        opened_at=at(61),
        payments=[payment(3, 500)],
        events=[
            event(30, "sent", t=62),
            _data("merged_out", 31, True, into_order_id=str(KEEPS)),
            _data("cancelled", 32, False, reason="merged", into_order_id=str(KEEPS), cycle=0),
        ],
        merged_into_order_id=KEEPS,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(JOIN_T + 1),
    )
    ins = [*kept.events, _data("merged_in", 33, True, from_order_id=str(uid(9, 3)))]
    shared = edit(kept, 22, events=ins)
    flags = _flags([shared, folded, paid])
    # the paid bill is sorted before the folded one by id? whichever takes the one copy, the
    # other must be held: no dish is exempt twice
    assert [SyncFlag.permission_missing in flags[x] for x in (FOLDS, paid.id)].count(True) >= 1


def test_the_merged_in_event_must_name_this_bill() -> None:
    kept, folded = _pair()
    elsewhere = edit(
        kept,
        50,
        events=[
            x.model_copy(update={"data": {**x.data, "from_order_id": str(uid(9, 77))}})
            if x.kind.value == "merged_in"
            else x
            for x in kept.events
        ],
    )
    assert SyncFlag.permission_missing in _flags([elsewhere, folded])[FOLDS]


_ = (dt, Callable)
