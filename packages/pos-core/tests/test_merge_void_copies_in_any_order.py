"""#655 (follow-up of #626, proposed): the #612 property with the copy in sight.

One tablet merges order A into order B and breaks rule 17's `was_prepared` (it marks every merge
void prepared); it sends B with a new, sent copy of each line it voided, and B's `merged_in`
event at the merge. Two other tablets void and change A meanwhile. The pushes arrive in any
order (contract 03 section 5.1 rule 2b, v0.29.1 and later):

- A's merge and B in two pushes (a tablet that breaks rule 17's one push): nothing moves. Every
  void stays as a device sent it, and the server ends with the same A in every order of arrival.
  The copy is then checked against the menu (`test_flags_merge_copies`), and a later push of the
  emptied order raises no flag of its own (`test_void_rewrite_proof`).
- In one push: only a merge's void (at its instant) of a line the server did not already hold
  voided turns not prepared, never more lines than B has copies, and nothing else changes. Which
  lines depends on what arrived first: a move never changes a void the server holds (proposed,
  `docs/decisions/pos-sync.md`).
"""

from collections.abc import Sequence
from itertools import permutations
from uuid import UUID

from hypothesis import example, given, settings
from hypothesis import strategies as st
from pos_documents import CTX, Op, act, at, event, order, uid
from test_merge_void_not_waste import OPS_LIST, _broken_merge

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

A_ID, B_ID = uid(9, 1), uid(9, 2)


def _target(merged: p.Order, t: float) -> p.Order:
    """Order B as the merging tablet sends it: a copy of each line its merge voided at second
    `t`, created then, sent as its source was (rule 17), and its `merged_in` event."""
    voided = [x for x in merged.lines if x.void is not None and x.void.at == at(t)]
    blank = {"void": None, "discount": None, "replaces_line_id": None, "superseded_by": None}
    fresh = {**blank, "check_id": uid(1, 1), "created_at": at(t)}
    copies = [
        x.model_copy(update={**fresh, "id": uid(2, 900 + n, 7)}) for n, x in enumerate(voided)
    ]
    merged_in = event(991, "merged_in", t=t, device=3)
    return order(copies, id=B_ID, folio="A-0002", events=[merged_in])


def _fact(x: p.OrderLine) -> tuple[UUID, str]:
    assert x.void is not None
    return x.id, x.void.model_dump_json()


def _arrive(
    pushes: Sequence[Sequence[p.Order]], merged: p.Order
) -> tuple[dict[UUID, p.Order], p.Order | None]:
    """What the server holds after these pushes, one after the other, and A as it held it just
    before the push that brought A's merge."""
    held: dict[UUID, p.Order] = {}
    before: p.Order | None = None
    for orders in pushes:
        if any(o is merged for o in orders):
            before = held.get(A_ID)
        request = PushRequest(
            device_id=CTX.device_id, location_id=CTX.location_id, sent_at=at(900),
            orders=as_json(list(orders)),
        )  # fmt: skip
        result = merge_push(request, StoredDocuments(orders=dict(held)), CTX)
        assert all(r.outcome is not PushOutcome.rejected for r in result.results)
        held |= {o.id: o for o in result.orders}
    return held, before


@settings(deadline=None, database=None, max_examples=100, derandomize=True)
@given(OPS_LIST, OPS_LIST, OPS_LIST, st.sampled_from([100, 102, 104, 131]))
# another tablet sends the taco to the kitchen the merging tablet copies unsent (found in CI)
@example([("line", 0, 0)], [("send", 0, 0)], [], 100)
def test_merge_void_copies_in_any_order(
    base_ops: list[Op], ops_a: list[Op], ops_b: list[Op], t: int
) -> None:
    base = act(order(), 0, base_ops, start=0)
    other = act(base, 1, ops_a, start=100)
    merged = _broken_merge(act(base, 2, ops_b, start=100), t + 10)
    target = _target(merged, t + 10)
    sent = {
        _fact(x)
        for doc in (base, other, merged) for x in doc.lines if x.void is not None
    }  # fmt: skip
    merge_voids = {
        x.id: x.void for x in merged.lines if x.void is not None and x.void.at == at(t + 10)
    }

    # With no other tablet's void in the way, the push rule 17 asks for moves the dish; unless
    # another tablet sent a line the merging one copied unsent (an unsent copy moves no sent
    # line, `test_merge_moved_lines`).
    only_the_merge = merge_voids and all(v.was_prepared for v in merge_voids.values())
    sent_elsewhere = {x.id for doc in (base, other) for x in doc.lines if x.sent_at is not None}
    copied_unsent = {x.id for x in merged.lines if x.sent_at is None} & sent_elsewhere
    alone = (
        only_the_merge
        and not copied_unsent
        and not any(x.void for doc in (base, other) for x in doc.lines)
    )

    ends = set()
    for pushes in permutations([[base], [other], [merged], [target]]):
        held, _ = _arrive(pushes, merged)
        a = held[A_ID]
        assert all(_fact(x) in sent for x in a.lines if x.void is not None), pushes
        assert all(x.void is None for x in held[B_ID].lines)
        ends.add(a.model_copy(update={"flags": []}).model_dump_json())
    assert len(ends) == 1

    for pushes in permutations([[base], [other], [merged, target]]):
        held, before = _arrive(pushes, merged)
        voided_before = {x.id for x in before.lines if x.void} if before is not None else set()
        moved = [x for x in held[A_ID].lines if x.void is not None and _fact(x) not in sent]
        for x in moved:
            assert x.void is not None and x.id not in voided_before, pushes
            as_sent = merge_voids.get(x.id)
            assert as_sent is not None and as_sent.was_prepared
            assert x.void == as_sent.model_copy(update={"was_prepared": False}), pushes
        assert len(moved) <= len(target.lines), pushes
        assert moved or not alone, pushes
