"""#481 (follow-up of #463, proposed): a table merge copies the emptied order's lines into the
other order as new lines (a line id belongs to one order). A new line that is the same as a line
the server held in an order the same push merges into this one (same item, quantity, price, tax
rate and options) is checked against that line, not the menu, so an honest merge after a price
rise is not held `price_changed`. Each line merged in backs one copy, once.

Tacos cost 110.00 when table 1's order A rang them; the menu now says 120.00. An hour in, one
push merges A into table 2's order B: A's line is voided and B gets a copy (times in seconds).
"""

import datetime as dt
from typing import Any
from uuid import UUID

from pos_documents import OTHER_LOC, T0, at, event, line, order, uid, void
from test_flags_price import KNOWS, MENU, TACOS

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

A_ID, B_ID, C_ID = uid(9, 1), uid(9, 2), uid(9, 3)
OLD = 11000
PRICE_NOW = MENU[(TACOS, T0.date())]
MERGE_T = 3600


def _held(**header: Any) -> p.Order:
    """Order A as the server holds it before the merge: one live taco at the old price."""
    fields: dict[str, Any] = {"id": A_ID, "folio": "A-0001"}
    return order([line(1, OLD, t=5)], **(fields | header))


def _merged(*, voided_at: float | None = MERGE_T, into: UUID = B_ID, **header: Any) -> p.Order:
    """Order A as the merge sends it: merged into `into`, its taco voided at `voided_at`."""
    taco = line(1, OLD, t=5)
    if voided_at is not None:
        taco = taco.model_copy(update={"void": void(voided_at)})
    events = header.pop("events", [event(1, "merged_out", t=MERGE_T)])
    fields: dict[str, Any] = {"id": A_ID, "folio": "A-0001", "merged_into_order_id": into}
    return order([taco], events=events, **(fields | header))


def _copy(n: int, price: int = OLD, *, t: float = MERGE_T) -> p.OrderLine:
    return line(n, price, t=t)


def _target(*lines: p.OrderLine, id: UUID = B_ID) -> p.Order:
    merged_in = event(2, "merged_in", t=MERGE_T)
    return order(list(lines), id=id, folio="A-0002", events=[merged_in])


def _flags(
    pushed: list[p.Order], stored: dict[UUID, p.Order] | None = None, of: UUID = B_ID
) -> list[SyncFlag]:
    """The flags of order `of` after a push of `pushed`, the server holding `stored` (by
    default A as `_held` gives it)."""
    request = PushRequest(
        device_id=KNOWS.device_id, location_id=KNOWS.location_id, sent_at=at(200),
        orders=as_json(pushed),
    )  # fmt: skip
    held = {A_ID: _held()} if stored is None else stored
    result = merge_push(request, StoredDocuments(orders=held), KNOWS)
    (b,) = [r for r in result.results if r.id == of]
    return b.flags


def test_a_copy_of_a_line_merged_in_is_not_held_but_any_other_line_is() -> None:
    assert _flags([_target(_copy(10)), _merged()]) == []
    # not the same line: another price, or a second copy of the one line
    assert _flags([_target(_copy(10, 10000)), _merged()]) == [SyncFlag.price_changed]
    assert _flags([_target(_copy(10), _copy(11)), _merged()]) == [SyncFlag.price_changed]
    # without the merge in the push, the copy is checked against the menu as before
    assert _flags([_target(_copy(10))]) == [SyncFlag.price_changed]


def test_only_a_line_the_merge_voided_backs_a_copy() -> None:
    copy = _target(_copy(10))
    # voided at the merge, a minute before its event: the merge's own void
    assert _flags([copy, _merged(voided_at=MERGE_T - 60)]) == []
    # still live in A: it was not moved, so A's sale still has it
    assert _flags([copy, _merged(voided_at=None)]) == [SyncFlag.price_changed]
    # voided long before the merge's event
    assert _flags([copy, _merged(voided_at=60)]) == [SyncFlag.price_changed]
    # voided already when the server held A: not moved by this merge
    held = _held()
    gone = held.model_copy(update={"lines": [held.lines[0].model_copy(update={"void": void(60)})]})
    assert _flags([copy, _merged()], {A_ID: gone}) == [SyncFlag.price_changed]


def test_a_prepared_void_before_the_merge_backs_no_copy() -> None:
    """#626 (proposed): a taco voided as waste a minute before the merge was thrown away, and
    stays waste (only a void at the merge's instant is a move, #612). A taco like it on B is a
    new sale, checked against the menu, so inventory takes the dish twice for two dishes."""
    merged = _merged(voided_at=MERGE_T - 60)
    taco = merged.lines[0]
    assert taco.void is not None
    waste = taco.void.model_copy(update={"was_prepared": True})
    wasted = merged.model_copy(update={"lines": [taco.model_copy(update={"void": waste})]})
    assert _flags([_target(_copy(10)), wasted]) == [SyncFlag.price_changed]


def test_only_an_open_unmerged_order_of_the_same_day_backs_copies() -> None:
    copy = _target(_copy(10))
    # held for its own price: no proof of the price
    flagged = _held(flags=[SyncFlag.price_changed])
    assert _flags([copy, _merged()], {A_ID: flagged}) == [SyncFlag.price_changed]
    # #517: held with an unknown item: its lines were never price-checked
    unchecked = {A_ID: _held(flags=[SyncFlag.unknown_menu_item])}
    assert _flags([copy, _merged()], unchecked) == [SyncFlag.price_changed]
    # held closed or cancelled: no table being merged
    ends: list[dict[str, Any]] = [
        {"status": p.OrderStatus.closed, "closed_at": at(100)},
        {"status": p.OrderStatus.cancelled, "cancelled_at": at(100)},
    ]
    for ended in ends:
        assert _flags([copy, _merged(**ended)], {A_ID: _held(**ended)}) == [SyncFlag.price_changed]
    # of another business date: its prices were another day's
    yesterday = T0.date() - dt.timedelta(days=1)
    other_day = {A_ID: _held(business_date=yesterday)}
    assert _flags([copy, _merged(business_date=yesterday)], other_day) == [SyncFlag.price_changed]
    # merged with no `merged_out` event, or into another order
    assert _flags([copy, _merged(events=[])]) == [SyncFlag.price_changed]
    assert _flags([copy, _merged(into=C_ID)]) == [SyncFlag.price_changed]


def test_an_order_merged_already_backs_nothing_in_a_later_push() -> None:
    """A merge is set once. Push 1 merges A into B with its copy; a later push sends A merged
    into C (an order with a lower id, which the merge would make A's target) with a copy too,
    or B with a second copy: A's line backed B's copy and backs nothing more."""
    stored = {A_ID: _merged(), B_ID: _target(_copy(10))}
    low = uid(9, 0)
    assert low < B_ID
    to_low = _merged(into=low)
    assert _flags([_target(_copy(11), id=low), to_low], stored, of=low) == [SyncFlag.price_changed]
    assert _flags([_target(_copy(10), _copy(11)), _merged()], stored) == [SyncFlag.price_changed]


def test_a_merged_order_the_server_refuses_backs_nothing() -> None:
    """The push merges A into B, but the server refuses A (here: sent for another location),
    so A stays live and unmerged: its line backs no copy, wherever A comes in the push."""
    elsewhere = _merged(location_id=OTHER_LOC)
    assert _flags([_target(_copy(10)), elsewhere]) == [SyncFlag.price_changed]
    assert _flags([elsewhere, _target(_copy(10))]) == [SyncFlag.price_changed]


def test_a_merge_sent_twice_backs_only_the_target_the_server_keeps() -> None:
    """One request sends A merged into B and then into C, each with a copy. The merge is set
    once and the server keeps the lower id, B: only B's copy is backed."""
    assert B_ID < C_ID
    pushed = [_target(_copy(10)), _target(_copy(11), id=C_ID), _merged(), _merged(into=C_ID)]
    assert _flags(pushed) == []
    assert _flags(pushed, of=C_ID) == [SyncFlag.price_changed]


def test_the_push_names_the_orders_whose_copies_it_backed() -> None:
    """The caller that stores the push must flag B itself if it then fails to store A
    (`PushMerge.backed_by`); only when B's copies would be held without A."""
    request = PushRequest(
        device_id=KNOWS.device_id, location_id=KNOWS.location_id, sent_at=at(200),
        orders=as_json([_target(_copy(10)), _merged()]),
    )  # fmt: skip
    merged = merge_push(request, StoredDocuments(orders={A_ID: _held()}), KNOWS)
    assert merged.backed_by == {B_ID: frozenset({A_ID})}
    at_menu = _target(_copy(10, PRICE_NOW))
    request = request.model_copy(update={"orders": as_json([at_menu, _merged()])})
    merged = merge_push(request, StoredDocuments(orders={A_ID: _held()}), KNOWS)
    assert merged.backed_by == {}


def test_a_line_new_in_the_merged_order_backs_nothing() -> None:
    """A line A gains in the push that merges it is new to the server too."""
    merged = _merged()
    gained = merged.model_copy(update={"lines": [*merged.lines, line(3, OLD, t=6)]})
    assert _flags([_target(_copy(10), _copy(11)), gained]) == [SyncFlag.price_changed]


def test_a_copy_dated_before_the_merge_is_no_copy() -> None:
    """A copy is made at the merge: one dated more than 5 minutes before A's `merged_out` event
    is checked against the menu."""
    assert _flags([_target(_copy(10, t=MERGE_T - 600)), _merged()]) == [SyncFlag.price_changed]
    assert _flags([_target(_copy(10, t=MERGE_T - 60)), _merged()]) == []


def test_b_s_own_line_rung_after_the_merge_uses_up_the_line() -> None:
    """B already holds a taco at the old price created after the merge: it uses A's line up,
    so the new copy is checked against the menu. B's own taco from before the merge does not."""
    own_before = line(20, OLD, t=2)
    stored = {A_ID: _held(), B_ID: _target(own_before)}
    assert _flags([_target(own_before, _copy(10)), _merged()], stored) == []
    own_after = line(21, OLD, t=MERGE_T)
    stored = {A_ID: _held(), B_ID: _target(own_after)}
    assert _flags([_target(own_after, _copy(10)), _merged()], stored) == [SyncFlag.price_changed]
