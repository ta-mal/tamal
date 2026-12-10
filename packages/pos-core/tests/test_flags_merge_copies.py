"""#481 (follow-up of #463, proposed): a table merge copies the emptied order's lines into the
other order as new lines (a line id belongs to one order). A new line that is the same as a line
the server already holds in an order merged into this one (same item, quantity, price, tax rate
and options) is checked against that line, not the menu, so an honest merge after a price rise
is not held `price_changed`. Each line merged in backs one copy.

Tacos cost 110.00 when table 1's order A rang them; the menu now says 120.00. A is merged into
table 2's order B an hour in: A's line is voided and B gets a copy (times in seconds).
"""

from typing import Any
from uuid import UUID

from pos_documents import at, event, line, order, uid, void
from test_flags_price import KNOWS

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

A_ID, B_ID, C_ID = uid(9, 1), uid(9, 2), uid(9, 3)
OLD = 11000
MERGE_T = 3600


def _source(*, voided_at: float | None = MERGE_T, into: UUID = B_ID, **header: Any) -> p.Order:
    """Order A as the server holds it: one taco at the old price, merged into `into`."""
    taco = line(1, OLD, t=5)
    if voided_at is not None:
        taco = taco.model_copy(update={"void": void(voided_at)})
    events = header.pop("events", [event(1, "merged_out", t=MERGE_T)])
    fields: dict[str, Any] = {"id": A_ID, "folio": "A-0001", "merged_into_order_id": into}
    return order([taco], events=events, **(fields | header))


def _copy(n: int, price: int = OLD, *, t: float = MERGE_T) -> p.OrderLine:
    return line(n, price, t=t)


def _target(*lines: p.OrderLine) -> p.Order:
    merged_in = event(2, "merged_in", t=MERGE_T)
    return order(list(lines), id=B_ID, folio="A-0002", events=[merged_in])


def _flags(
    pushed: list[p.Order],
    *,
    stored: dict[UUID, p.Order] | None = None,
    merged_in: dict[UUID, p.Order] | None = None,
) -> list[SyncFlag]:
    """B's flags after a push of `pushed`. `stored`: what the server holds of the pushed ids;
    `merged_in`: the other stored orders merged into one the push names."""
    request = PushRequest(
        device_id=KNOWS.device_id, location_id=KNOWS.location_id, sent_at=at(200),
        orders=as_json(pushed),
    )  # fmt: skip
    held = StoredDocuments(orders=stored or {}, merge_sources=merged_in or {})
    result = merge_push(request, held, KNOWS)
    (b,) = [r for r in result.results if r.id == B_ID]
    return b.flags


def test_a_copy_of_a_line_merged_in_is_not_held_but_any_other_line_is() -> None:
    a = _source()
    assert _flags([_target(_copy(10))], merged_in={A_ID: a}) == []
    # not the same line: another price, or a second copy of the one line
    assert _flags([_target(_copy(10, 10000))], merged_in={A_ID: a}) == [SyncFlag.price_changed]
    two = _target(_copy(10), _copy(11))
    assert _flags([two], merged_in={A_ID: a}) == [SyncFlag.price_changed]


def test_only_a_line_the_source_still_had_at_its_merge_backs_a_copy() -> None:
    copy = _target(_copy(10))
    assert _flags([copy], merged_in={A_ID: _source(voided_at=None)}) == []
    # voided at the merge, a minute before its event: the merge's own void
    assert _flags([copy], merged_in={A_ID: _source(voided_at=MERGE_T - 60)}) == []
    # voided long before the merge (an earlier void, not the merge's own)
    assert _flags([copy], merged_in={A_ID: _source(voided_at=60)}) == [SyncFlag.price_changed]
    # a source held for its own price is no proof of the price
    flagged = _source(flags=[SyncFlag.price_changed])
    assert _flags([copy], merged_in={A_ID: flagged}) == [SyncFlag.price_changed]
    # an order merged into another order backs nothing here
    elsewhere = _source(into=C_ID)
    assert _flags([copy], merged_in={A_ID: elsewhere}) == [SyncFlag.price_changed]


def test_the_merge_may_come_in_the_same_push_as_the_copies() -> None:
    """A was stored open and unmerged; the push brings B with the copy first, then A merged into
    B with its line voided: A's stored line backs the copy."""
    stored_a = _source(voided_at=None, merged_into_order_id=None, events=[])
    pushed_a = _source()
    assert _flags([_target(_copy(10)), pushed_a], stored={A_ID: stored_a}) == []
    # a line A did not have before this push backs nothing: it is new to the server too
    new_in_a = pushed_a.model_copy(update={"lines": [*pushed_a.lines, line(3, OLD, t=6)]})
    two = _target(_copy(10), _copy(11))
    assert _flags([two, new_in_a], stored={A_ID: stored_a}) == [SyncFlag.price_changed]


def test_a_copy_the_server_already_has_uses_up_the_line_it_came_from() -> None:
    a = _source()
    own = line(20, OLD, t=2)  # B's own taco, rung before the merge (and before the rise)
    before = _target(own)
    assert _flags([_target(own, _copy(10))], stored={B_ID: before}, merged_in={A_ID: a}) == []
    # stored already with its copy: a second copy of the one line is a new sale
    stored = {B_ID: _target(own, _copy(10))}
    again = _target(own, _copy(10), _copy(11, t=MERGE_T + 60))
    assert _flags([again], stored=stored, merged_in={A_ID: a}) == [SyncFlag.price_changed]
