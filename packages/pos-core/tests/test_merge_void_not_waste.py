"""#612 (proposed): a table merge's voids are no waste.

A merge voids the emptied order's live lines and copies them onto the other order. The dish
moved; nothing was thrown away. Inventory reads a void marked `was_prepared` as waste (#182), so
such a void would take the dish from stock twice: as waste here and as a sale through the copy.
The server stores a void a merge made (dated at or after the order's `merged_out` event) with
`was_prepared` false, whatever the device sent, and never refuses it.

Table 1's order A has a taco; at MERGE_T one push merges A into table 2's order B (times in
seconds).
"""

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from pos_documents import CTX, at, event, line, order, uid, void

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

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
    assert _prepared(_after([_b(), _a(MERGE_T + 30)])) == [False]  # after the event too
    assert _prepared(_after([_b(), _a(prepared=False)])) == [False]
    # nothing else changes: the copy is live, the void keeps who and when
    held = _after([_b(), _a()])
    assert [x.void for x in held[B_ID].lines] == [None]
    (taco,) = held[A_ID].lines
    assert taco.void is not None and taco.void.at == at(MERGE_T) and taco.void.by == void().by


def test_a_void_before_the_merge_or_without_one_keeps_what_was_sent() -> None:
    # a dish thrown away before the table was merged is still waste
    assert _prepared(_after([_b(), _a(MERGE_T - 1)])) == [True]
    assert _prepared(_after([_b(), _a(60)])) == [True]
    # no merge, or a merge with no `merged_out` event to date it
    assert _prepared(_after([_a(merged=False)])) == [True]
    assert _prepared(_after([_b(), _a(out=False)])) == [True]


def test_whatever_arrives_first_the_server_holds_the_same_order() -> None:
    together = _after([_b(), _a()])[A_ID]
    # a prepared void reached the server before the merge did
    assert _after([_a(merged=False)], [_b(), _a()])[A_ID] == together
    # the merge reached it before the void: the line was live, then voided as prepared
    assert _after([_b(), _a(None)], [_a()])[A_ID] == together
    # the same merge pushed again as prepared changes nothing
    again = _after([_b(), _a(prepared=False)], [_a()])
    assert again[A_ID] == together and _prepared(again) == [False]
