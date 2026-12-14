"""#626 (proposed, the recommended default): a table merge's void is a move only when the push
that brings it also brings the dish on the other order.

A merge voids the emptied order's lines at its `merged_out` event, copies them onto the other
order and pushes both in one push (contract 03 section 5.3 rule 17). Since #612 the server stores
such a void not prepared, so inventory takes the dish once. Since #626 it does so only for a line
of which the same push brings a new copy to the order it was merged into, with that order's
`merged_in` event at the merge's instant: same item, quantity, price, tax rate and options,
created within 5 minutes of the merge, not superseded, sent if the line was; one copy per line,
shared out among every order of the push merged into it.

- item 5: a merge void with no copy keeps what the device sent (a dish marked prepared that is on
  no order was thrown away);
- item 4: a merge's void of a sent line still needs `pos.void`, like any void: a waiter's merge is
  held `permission_missing` for a manager to look at;
- item 3 (`test_flags_merge_copies`): a prepared void before a merge backs no copy (#481).

Table 1's order A has a sent taco; at MERGE_T the waiter merges A into table 2's order B (times
in seconds).
"""

from dataclasses import replace
from typing import Any
from uuid import UUID

from pos_documents import CTX, OTHER_LOC, STAFF, WAITER, at, event, line, order, uid, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

A_ID, B_ID, A2_ID = uid(9, 1), uid(9, 2), uid(9, 3)
MERGE_T = 3600
STAFFED = replace(CTX, staff=STAFF)
"""Knows who may do what (`permission_missing`); checks no PIN proofs."""


def _taco(n: int, *, t: float = 5, item: int = 0) -> p.OrderLine:
    return line(n, t=t, item=item).model_copy(update={"sent_at": at(t)})


def _a(*, prepared: bool = True, lines: int = 1, id: UUID = A_ID) -> p.Order:
    """Order A as the waiter's merge sends it: its sent tacos voided by her at the merge."""
    gone = void(MERGE_T, by=WAITER, was_prepared=prepared)
    first = 1 if id == A_ID else 5
    tacos = [_taco(n).model_copy(update={"void": gone}) for n in range(first, first + lines)]
    out = event(1 if id == A_ID else 3, "merged_out", t=MERGE_T, by=WAITER)
    return order(
        tacos, id=id, folio=f"A-{id.int % 100:04d}", events=[out], merged_into_order_id=B_ID
    )


def _b(*copies: p.OrderLine, merged_in_t: float | None = MERGE_T) -> p.Order:
    events = [] if merged_in_t is None else [event(2, "merged_in", t=merged_in_t, by=WAITER)]
    return order(list(copies), id=B_ID, folio="A-0002", events=events)


COPY = _taco(10, t=MERGE_T)
"""B's copy of A's taco."""


def _request(orders: list[p.Order]) -> PushRequest:
    return PushRequest(
        device_id=STAFFED.device_id, location_id=STAFFED.location_id, sent_at=at(MERGE_T + 60),
        orders=as_json(orders),
    )  # fmt: skip


def _push(*pushes: list[p.Order], ctx: Any = STAFFED) -> tuple[p.Order, list[SyncFlag]]:
    """Order A as the server holds it after these pushes, one after the other, and its flags
    from the last push that named it."""
    held: dict[UUID, p.Order] = {}
    flags: list[SyncFlag] = []
    for orders in pushes:
        result = merge_push(_request(orders), StoredDocuments(orders=dict(held)), ctx)
        assert all(r.outcome is not PushOutcome.rejected for r in result.results)
        held |= {o.id: o for o in result.orders}
        flags = next((r.flags for r in result.results if r.id == A_ID), flags)
    return held[A_ID], flags


def _prepared(a: p.Order) -> list[bool]:
    return [x.void.was_prepared for x in a.lines if x.void is not None]


# Item 5 ---------------------------------------------------------------------------------------


def test_a_merge_void_is_not_prepared_only_with_its_copy_in_the_same_push() -> None:
    assert _prepared(_push([_b(COPY), _a()])[0]) == [False]
    assert _prepared(_push([_a(), _b(COPY)])[0]) == [False]
    # no copy: another dish, a taco rung long before or after the merge, or B not in the push
    others = (
        _taco(10, t=MERGE_T, item=1), _taco(10, t=5), _taco(10, t=MERGE_T + 400),
    )  # fmt: skip
    for target in [[_b(x)] for x in others] + [[]]:
        assert _prepared(_push([*target, _a()])[0]) == [True], target


def test_a_copy_an_earlier_push_stored_moves_nothing() -> None:
    """Rule 17 pushes the copy with the merge. One the server already holds was some other
    merge's, or B's own sale, so it moves nothing, even when B comes again with A."""
    assert _prepared(_push([_b(COPY)], [_a()])[0]) == [True]
    assert _prepared(_push([_b(COPY)], [_b(COPY), _a()])[0]) == [True]


def test_a_void_the_server_held_before_the_merge_is_not_moved_by_it() -> None:
    held_waste = _a().model_copy(update={"merged_into_order_id": None, "events": []})
    assert _prepared(_push([held_waste], [_b(COPY), _a()])[0]) == [True]


def test_one_copy_moves_one_line() -> None:
    assert sorted(_prepared(_push([_b(COPY), _a(lines=2)])[0])) == [False, True]


def test_one_copy_moves_one_line_of_all_the_orders_merged_into_it() -> None:
    """A and A2 each had a sent taco and both are merged into B, which has one copy: the order
    with the lower id gets it, whichever order the push names them in."""
    for pushed in ([_b(COPY), _a(), _a(id=A2_ID)], [_a(id=A2_ID), _a(), _b(COPY)]):
        result = merge_push(_request(pushed), StoredDocuments(), STAFFED)
        held = {o.id: o for o in result.orders}
        assert (_prepared(held[A_ID]), _prepared(held[A2_ID])) == ([False], [True]), pushed


def test_an_unsent_copy_moves_no_sent_line() -> None:
    """Rule 17: a copy keeps its source's `sent_at`. An unsent one could be voided on B with no
    permission, so the sent taco would be in stock again and on no order."""
    assert _prepared(_push([_b(line(10, t=MERGE_T)), _a()])[0]) == [True]


def test_a_copy_the_same_push_voids_moves_nothing() -> None:
    """#655: a copy voided in the push that brings it is no dish on the other order. Counting
    it would take the taco off both orders, with only `permission_missing` to show it."""
    for prepared in (False, True):
        gone = void(MERGE_T + 30, by=WAITER, was_prepared=prepared)
        voided = COPY.model_copy(update={"void": gone})
        assert _prepared(_push([_b(voided), _a()])[0]) == [True], prepared


def test_the_other_order_needs_its_merged_in_event_at_the_merge() -> None:
    for target in (_b(COPY, merged_in_t=None), _b(COPY, merged_in_t=MERGE_T + 1)):
        assert _prepared(_push([target, _a()])[0]) == [True]


def test_a_target_the_server_refuses_shows_no_copy() -> None:
    """B's id is another location's order, or the caller refuses it: B is never stored, so its
    copy moves nothing."""
    theirs = _b(COPY).model_copy(update={"location_id": OTHER_LOC})
    for stored in (
        StoredDocuments(orders={B_ID: theirs}),
        StoredDocuments(refused_orders=frozenset({B_ID})),
    ):
        result = merge_push(_request([_b(COPY), _a()]), stored, STAFFED)
        (a,) = [o for o in result.orders if o.id == A_ID]
        assert _prepared(a) == [True]


# Item 4 ---------------------------------------------------------------------------------------


def test_a_waiters_merge_of_sent_lines_still_needs_the_void_permission() -> None:
    """Decided (proposed): a merge's void needs `pos.void` like any void of a sent line, copy or
    not; the dish's stock is right, and a manager looks at the waiter's merge."""
    for target in ([_b(COPY)], [_b()], []):
        _, flags = _push([*target, _a(prepared=False)])
        assert SyncFlag.permission_missing in flags, target
    _, flags = _push([_b(COPY), _a(prepared=False)], ctx=replace(STAFFED, staff=None))
    assert flags == []


def test_a_re_push_that_points_the_merge_elsewhere_keeps_the_flag() -> None:
    """#655 (security 4 of PR #652): `permission_missing` is worked out again on every push.
    Sending A again merged into another order C, which has a matching taco, changes neither
    A's target (set once) nor its void, so the waiter's merge stays flagged."""
    c_id = uid(9, 4)
    other = _taco(11, t=MERGE_T)
    c = order([other], id=c_id, folio="A-0004", events=[event(4, "merged_in", t=MERGE_T)])
    first, flags = _push([_b(COPY), _a(prepared=False)])
    assert SyncFlag.permission_missing in flags
    elsewhere = _a(prepared=False).model_copy(update={"merged_into_order_id": c_id})
    again, flags = _push([_b(COPY), _a(prepared=False)], [c, elsewhere])
    assert SyncFlag.permission_missing in flags
    assert again.merged_into_order_id == B_ID and again.lines == first.lines


def test_the_order_a_tablet_ends_a_millisecond_after_its_merge_still_moves_its_lines() -> None:
    """#170: the tablet writes the merge, then cancels the emptied order 1 ms later (the merge
    first, so a cancel that follows it keeps what the merge moved). The void stays a move, and a
    person who may void (the waiter's void is the manager's) raises no flag."""
    ended = _a().model_copy(
        update={
            "status": p.OrderStatus.cancelled,
            "cancelled_at": at(MERGE_T + 0.001),
            "events": [
                *_a().events,
                event(9, "cancelled", t=MERGE_T + 0.001, by=WAITER),
            ],
        }
    )
    held, flags = _push([_b(COPY), ended], ctx=replace(STAFFED, staff=None))
    assert _prepared(held) == [False]
    assert held.merged_into_order_id == B_ID
    assert flags == []
