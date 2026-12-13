"""#612 (proposed): a table merge's voids are no waste.

A merge voids the emptied order's live lines and copies them onto the other order. The dish
moved; nothing was thrown away. Inventory reads a void marked `was_prepared` as waste (#182), so
such a void would take the dish from stock twice: as waste here and as a sale through the copy.
The server stores a void a merge made (dated exactly at the order's `merged_out` event) with
`was_prepared` false, whatever the device sent, and never refuses it; since #626 only for a line
the other order holds a copy of (`test_merge_moved_lines`).

Table 1's order A has a taco; at MERGE_T one push merges A into table 2's order B (times in
seconds).
"""

from collections.abc import Sequence
from itertools import permutations
from typing import Any
from uuid import UUID

from hypothesis import given, settings
from hypothesis import strategies as st
from pos_documents import CTX, OPS, Op, act, at, edit, event, line, order, uid, void

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_order, merge_push

OPS_LIST = st.lists(
    st.tuples(st.sampled_from(OPS), st.integers(0, 999), st.integers(0, 999)), max_size=8
)

A_ID, B_ID = uid(9, 1), uid(9, 2)
MERGE_T = 3600


def _a(
    voided_at: float | None = MERGE_T, *, prepared: bool = True, merged: bool = True,
    out: bool = True,
) -> p.Order:  # fmt: skip
    """Order A as a device sends it: its taco voided at `voided_at` (None: live), merged into B
    with its `merged_out` event at MERGE_T when `merged` (no event when not `out`)."""
    taco = line(1, t=5)
    if voided_at is not None:
        taco = taco.model_copy(update={"void": void(voided_at, was_prepared=prepared)})
    header: dict[str, Any] = {"merged_into_order_id": B_ID} if merged else {}
    events = [event(1, "merged_out", t=MERGE_T)] if merged and out else []
    return order([taco], id=A_ID, events=events, **header)


def _b() -> p.Order:
    """Order B with the copy of A's taco."""
    merged_in = event(2, "merged_in", t=MERGE_T)
    return order([line(10, t=MERGE_T)], id=B_ID, folio="A-0002", events=[merged_in])


def _after(*pushes: Sequence[p.Order]) -> dict[UUID, p.Order]:
    """What the server holds after these pushes, one after the other."""
    held: dict[UUID, p.Order] = {}
    for orders in pushes:
        request = PushRequest(
            device_id=CTX.device_id, location_id=CTX.location_id, sent_at=at(MERGE_T + 60),
            orders=as_json(orders),
        )  # fmt: skip
        result = merge_push(request, StoredDocuments(orders=dict(held)), CTX)
        assert all(r.outcome is not PushOutcome.rejected for r in result.results)
        held |= {o.id: o for o in result.orders}
    return held


def _prepared(held: dict[UUID, p.Order]) -> list[bool]:
    return [x.void.was_prepared for x in held[A_ID].lines if x.void is not None]


def test_a_merges_void_is_stored_not_prepared_whatever_the_device_sent() -> None:
    assert _prepared(_after([_b(), _a()])) == [False]
    assert _prepared(_after([_b(), _a(prepared=False)])) == [False]
    # nothing else changes: the copy is live, the void keeps who and when
    held = _after([_b(), _a()])
    assert [x.void for x in held[B_ID].lines] == [None]
    (taco,) = held[A_ID].lines
    assert taco.void is not None and taco.void.at == at(MERGE_T) and taco.void.by == void().by


def test_a_void_not_at_the_merge_or_without_one_keeps_what_was_sent() -> None:
    # a dish thrown away before the table was merged is still waste
    assert _prepared(_after([_b(), _a(MERGE_T - 1)])) == [True]
    assert _prepared(_after([_b(), _a(60)])) == [True]
    # after it: another tablet, offline, rang the taco and threw it away; the merge never saw
    # nor copied it, so it is waste
    assert _prepared(_after([_b(), _a(MERGE_T + 1)])) == [True]
    # no merge, or a merge with no `merged_out` event to date it
    assert _prepared(_after([_a(merged=False)])) == [True]
    assert _prepared(_after([_b(), _a(out=False)])) == [True]


def test_only_the_push_rule_17_asks_for_moves_the_dish() -> None:
    """Since #626 a merge's void is a move only when its own push brings the copy (rule 17):
    any other order of arrival keeps the void as the device sent it."""
    together = _after([_b(), _a()])[A_ID]
    assert _prepared({A_ID: together}) == [False]
    # a prepared void reached the server before the merge did: it was no part of the merge
    assert _prepared(_after([_a(merged=False)], [_b(), _a()])) == [True]
    # the copy reached it in an earlier push than the void
    assert _prepared(_after([_b(), _a(None)], [_a()])) == [True]
    # the same merge pushed again as prepared changes nothing
    again = _after([_b(), _a(prepared=False)], [_a()])
    assert again[A_ID] == together and _prepared(again) == [False]


def _broken_merge(document: p.Order, t: float) -> p.Order:
    """A tablet that breaks rule 17: it merges the order at second `t` and voids every live
    line as prepared."""
    gone = void(t, was_prepared=True)
    lines = [x.model_copy(update={"void": gone}) if x.void is None else x for x in document.lines]
    out = event(990, "merged_out", t=t, device=3)
    return edit(document, t, lines=lines, merged_into_order_id=B_ID, events=[*document.events, out])


@settings(deadline=None, database=None, max_examples=150, derandomize=True)
@given(OPS_LIST, OPS_LIST, OPS_LIST, st.sampled_from([100, 102, 104, 131]))
def test_any_history_with_a_merge_ends_the_same_and_with_no_copy_keeps_voids_as_sent(
    base_ops: list[Op], ops_a: list[Op], ops_b: list[Op], t: int
) -> None:
    """Other tablets void lines (some as prepared, some at the merge's instant) while one
    merges the order; whatever order the pushes arrive in, the server holds the same order.
    Since #626 a merge's void is no waste only with a copy on the other order in sight, and
    here none is, so every void stays as a device sent it (the merge's too)."""
    # TODO: #655 the same property with the copy in sight, arriving in any order.
    base = act(order(), 0, base_ops, start=0)
    other = act(base, 1, ops_a, start=100)
    merged = _broken_merge(act(base, 2, ops_b, start=100), t + 10)
    ends = set()
    for pushes in permutations([base, other, merged]):
        stored: p.Order | None = None
        for pushed in pushes:
            done = merge_order(stored, pushed, CTX)
            assert done.document is not None
            stored = done.document
        assert stored is not None
        ends.add(stored.model_copy(update={"flags": []}).model_dump_json())
        sent = {
            (x.id, x.void.model_dump_json())
            for doc in (base, other, merged) for x in doc.lines if x.void is not None
        }  # fmt: skip
        for x in stored.lines:
            if x.void is not None:
                assert (x.id, x.void.model_dump_json()) in sent
    assert len(ends) == 1
