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
    copy = _sent(10, JOIN_T).model_copy(update={"created_at": at(JOIN_T)})
    target = order(
        [_sent(2, 0), copy],
        id=KEEPS,
        table_id=TABLE,
        events=[event(4, "sent", t=1), _data("merged_in", 5, automatic, from_order_id=str(FOLDS))],
    )
    return [target, source]


def _flags(orders: list[p.Order]) -> dict[Any, list[SyncFlag]]:
    request = PushRequest(
        device_id=CTX.device_id, location_id=CTX.location_id, sent_at=at(JOIN_T + 60),
        orders=as_json(orders),
    )  # fmt: skip
    done = merge_push(request, StoredDocuments(), KNOWS)
    assert all(r.outcome is not PushOutcome.rejected for r in done.results)
    return {r.id: r.flags for r in done.results}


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


_ = (dt, Callable)
