"""#626 (proposed, the recommended default): a table merge's void counts as a move only when the
dish is on the other order.

A merge voids the emptied order's lines at its `merged_out` event and copies them onto the other
order (contract 03 section 5.3 rule 17). Since #612 the server stores such a void not prepared,
so inventory takes the dish once. Since #626 it does so only for a line the order it was merged
into holds a copy of (same item, quantity, price, tax rate and options, created at or after the
merge less the clock tolerance; one copy per line), in this push or as the server holds it:

- item 5: a merge void with no copy keeps what the device sent (a dish marked prepared that is on
  no order was thrown away);
- item 4: a moved line's void needs no `pos.void`, so a waiter's honest merge of sent lines is not
  held `permission_missing`; one with no copy still needs it (a "merge" that drops sent dishes
  is a void like any other);
- item 3: a prepared void up to 5 minutes before a merge no longer backs a copy (#481): the dish
  was thrown away, so a line like it on the other order is a new sale, checked against the menu.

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

A_ID, B_ID = uid(9, 1), uid(9, 2)
MERGE_T = 3600
STAFFED = replace(CTX, staff=STAFF)
"""Knows who may do what (`permission_missing`); checks no PIN proofs."""


def _taco(n: int, *, t: float = 5, item: int = 0) -> p.OrderLine:
    return line(n, t=t, item=item).model_copy(update={"sent_at": at(t)})


def _a(*, prepared: bool = False, voided_at: float = MERGE_T, lines: int = 1) -> p.Order:
    """Order A as the waiter's merge sends it: its sent tacos voided by her at `voided_at`."""
    gone = void(voided_at, by=WAITER, was_prepared=prepared)
    tacos = [_taco(n).model_copy(update={"void": gone}) for n in range(1, lines + 1)]
    out = event(1, "merged_out", t=MERGE_T, by=WAITER)
    return order(tacos, id=A_ID, events=[out], merged_into_order_id=B_ID)


def _b(*copies: p.OrderLine) -> p.Order:
    merged_in = event(2, "merged_in", t=MERGE_T, by=WAITER)
    return order(list(copies), id=B_ID, folio="A-0002", events=[merged_in])


COPY = _taco(10, t=MERGE_T)
"""B's copy of A's taco."""


def _push(*pushes: list[p.Order], ctx: Any = STAFFED) -> tuple[p.Order, list[SyncFlag]]:
    """Order A as the server holds it after these pushes, one after the other, and its flags
    from the last one."""
    held: dict[UUID, p.Order] = {}
    flags: list[SyncFlag] = []
    for orders in pushes:
        request = PushRequest(
            device_id=ctx.device_id, location_id=ctx.location_id, sent_at=at(MERGE_T + 60),
            orders=as_json(orders),
        )  # fmt: skip
        result = merge_push(request, StoredDocuments(orders=dict(held)), ctx)
        assert all(r.outcome is not PushOutcome.rejected for r in result.results)
        held |= {o.id: o for o in result.orders}
        flags = next((r.flags for r in result.results if r.id == A_ID), flags)
    return held[A_ID], flags


def _prepared(a: p.Order) -> list[bool]:
    return [x.void.was_prepared for x in a.lines if x.void is not None]


# Item 5 ---------------------------------------------------------------------------------------


def test_a_merge_void_is_not_prepared_only_when_the_other_order_has_the_dish() -> None:
    assert _prepared(_push([_b(COPY), _a(prepared=True)])[0]) == [False]
    # no copy: B has another dish, a taco rung before the merge, or B is not in sight
    for target in ([_b(_taco(10, t=MERGE_T, item=1))], [_b(_taco(10, t=5))], []):
        assert _prepared(_push([*target, _a(prepared=True)])[0]) == [True], target


def test_the_other_order_the_server_already_holds_counts() -> None:
    a, _ = _push([_b(COPY)], [_a(prepared=True)])
    assert _prepared(a) == [False]


def test_one_copy_moves_one_line() -> None:
    assert sorted(_prepared(_push([_b(COPY), _a(prepared=True, lines=2)])[0])) == [False, True]


# Item 4 ---------------------------------------------------------------------------------------


def test_a_waiters_merge_of_sent_lines_needs_no_void_permission_when_the_dishes_moved() -> None:
    _, flags = _push([_b(COPY), _a()])
    assert SyncFlag.permission_missing not in flags
    _, flags = _push([_b(COPY)], [_a()])
    assert SyncFlag.permission_missing not in flags


def test_a_merge_that_drops_sent_dishes_still_needs_the_permission() -> None:
    for target in ([_b()], [], [_b(_taco(10, t=MERGE_T, item=1))]):
        _, flags = _push([*target, _a()])
        assert SyncFlag.permission_missing in flags, target
    # two tacos voided, one copied: the other one was dropped
    _, flags = _push([_b(COPY), _a(lines=2)])
    assert SyncFlag.permission_missing in flags


# What counts as a copy (review of PR #652) -----------------------------------------------------


def test_an_unsent_copy_moves_no_sent_line() -> None:
    """Rule 17: a copy keeps its source's `sent_at`. An unsent one could be voided on B with no
    permission, so the sent taco would vanish from both orders unflagged."""
    unsent = line(10, t=MERGE_T)
    a, flags = _push([_b(unsent), _a(prepared=True)])
    assert _prepared(a) == [True] and SyncFlag.permission_missing in flags


def test_one_copy_moves_one_line_of_all_the_orders_merged_into_it() -> None:
    """A1 and A2 each had a sent taco and both are merged into B, which has one copy: only the
    order with the lower id gets it, whichever order the push names them in."""
    a2_id = uid(9, 3)
    a2 = _a().model_copy(update={"id": a2_id, "folio": "A-0003"})
    for pushed in ([_b(COPY), _a(), a2], [a2, _a(), _b(COPY)]):
        request = PushRequest(
            device_id=STAFFED.device_id, location_id=STAFFED.location_id,
            sent_at=at(MERGE_T + 60), orders=as_json(pushed),
        )  # fmt: skip
        result = merge_push(request, StoredDocuments(), STAFFED)
        flags = {r.id: r.flags for r in result.results}
        assert SyncFlag.permission_missing not in flags[A_ID]
        assert SyncFlag.permission_missing in flags[a2_id]


def test_the_other_order_needs_its_merged_in_event_at_the_merge() -> None:
    no_event = order([COPY], id=B_ID, folio="A-0002")
    late = order([COPY], id=B_ID, folio="A-0002", events=[event(2, "merged_in", t=MERGE_T + 1)])
    for target in (no_event, late):
        a, flags = _push([target, _a(prepared=True)])
        assert _prepared(a) == [True] and SyncFlag.permission_missing in flags


def test_a_target_the_server_refuses_shows_no_copy() -> None:
    """B's id is another location's order, or the caller refuses it: B is never stored, so its
    copy moves nothing."""
    theirs = _b(COPY).model_copy(update={"location_id": OTHER_LOC})
    for stored in (
        StoredDocuments(orders={B_ID: theirs}),
        StoredDocuments(refused_orders=frozenset({B_ID})),
    ):
        request = PushRequest(
            device_id=STAFFED.device_id, location_id=STAFFED.location_id,
            sent_at=at(MERGE_T + 60), orders=as_json([_b(COPY), _a(prepared=True)]),
        )  # fmt: skip
        result = merge_push(request, stored, STAFFED)
        (a,) = [o for o in result.orders if o.id == A_ID]
        assert _prepared(a) == [True]
