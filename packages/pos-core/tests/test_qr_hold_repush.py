"""#944: the hold of a QR fact a device made (`device_qr_fact`, #903) survives every later push.

A tablet that forged a `qr` payment must not get it accepted by pushing the order again: the
same copy, a copy with other changes, a pulled copy (with or without its flags), a copy from
another device that never saw the fact, in any order of arrival, through `merge_push` too. Only
a person's clearance acts on the hold (section 5.9), and it lifts no flag."""

import os
from collections.abc import Callable
from dataclasses import replace
from itertools import permutations

from hypothesis import given, settings
from hypothesis import strategies as st
from pos_documents import OPS, Op, act, at, edit, line, order, payment, uid
from qr_documents import KNOWS, qr_event, qr_payment

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_order, merge_push

EXAMPLES = int(os.environ.get("MERGE_EXAMPLES", "100"))
PROPERTY = settings(
    deadline=None,
    database=None,
    max_examples=EXAMPLES,
    derandomize="MERGE_EXAMPLES" not in os.environ,
)
BASE = order([line(1)])
DUE = BASE.totals.total
HELD = {SyncFlag.permission_missing, SyncFlag.device_qr_fact}
FORGED = edit(BASE, 5, payments=[qr_payment(50, DUE)], events=[qr_event(60)])
Step = Callable[[p.Order | None], p.Order]


def _device(doc: p.Order) -> Step:
    def run(stored: p.Order | None) -> p.Order:
        merged = merge_order(stored, doc, KNOWS).document
        assert merged is not None
        return merged

    return run


def _end(steps: tuple[Step, ...]) -> p.Order:
    stored: p.Order | None = merge_order(None, BASE, KNOWS).document
    for step in steps:
        stored = step(stored)
    assert stored is not None
    return stored


def _held(doc: p.Order) -> bool:
    return set(doc.flags) >= HELD


HELD_ORDER = _end((_device(FORGED),))


def test_the_forged_qr_payment_is_kept_and_held() -> None:
    assert [x.method for x in HELD_ORDER.payments] == [p.PaymentMethod.qr]
    assert _held(HELD_ORDER)


def test_the_same_copy_pushed_again_keeps_the_hold() -> None:
    again = merge_order(HELD_ORDER, FORGED, KNOWS)
    assert again.result.outcome is PushOutcome.unchanged
    assert again.document is not None and _held(again.document)
    assert _held(_end((_device(FORGED),) * 5))


def test_the_copy_pushed_again_with_other_changes_keeps_the_hold() -> None:
    changes = (
        edit(FORGED, 20, note="otra"),
        edit(FORGED, 21, lines=[*FORGED.lines, line(2, t=21)]),
        edit(FORGED, 22, guests=4),
        edit(FORGED, 23, status=p.OrderStatus.closed, closed_at=at(23)),
        edit(FORGED, 24, payments=[*FORGED.payments, payment(3, 100, method="cash", t=24)]),
    )
    for changed in changes:
        assert _held(_end((_device(FORGED), _device(changed)))), changed.updated_at
    assert _held(_end((_device(FORGED), *(_device(x) for x in changes))))


def test_a_pulled_copy_pushed_back_keeps_the_hold_whatever_its_flags_say() -> None:
    for flags in (HELD_ORDER.flags, [], [SyncFlag.reference_redacted]):
        pulled = HELD_ORDER.model_copy(update={"flags": flags})
        assert _held(_end((_device(FORGED), _device(pulled))))
        assert _held(_end((_device(FORGED), _device(edit(pulled, 30, note="x")))))


def test_a_copy_without_the_qr_fact_from_another_device_keeps_the_hold_in_any_order() -> None:
    stale = edit(BASE, 10, note="mesa 4")  # never saw the forged payment
    plain = edit(BASE, 11, lines=[*BASE.lines, line(2, t=11, device=2)])
    steps = (_device(FORGED), _device(stale), _device(plain), _device(FORGED))
    ends = {_end(arrival).model_dump_json() for arrival in permutations(steps)}
    assert len(ends) == 1
    assert _held(_end(steps))


def test_a_reversal_of_the_forged_payment_keeps_the_hold() -> None:
    forged = HELD_ORDER.payments[0]
    reversed_ = forged.model_copy(
        update={"reversal": p.PaymentReversal(at=at(40), by=forged.created_by, reason_code="x")}
    )
    reversed_copy = edit(HELD_ORDER, 40, payments=[reversed_])
    assert _held(_end((_device(FORGED), _device(reversed_copy))))
    # the reversal is itself a new QR fact: a later unrelated change must keep the hold too
    later = edit(reversed_copy, 41, note="otra")
    assert _held(_end((_device(FORGED), _device(reversed_copy), _device(later))))


def test_the_forged_payment_sent_again_as_card_with_its_id_stays_qr_and_held() -> None:
    as_card = HELD_ORDER.payments[0].model_copy(update={"method": p.PaymentMethod.card})
    end = _end((_device(FORGED), _device(edit(HELD_ORDER, 42, payments=[as_card], flags=[]))))
    assert [x.method for x in end.payments] == [p.PaymentMethod.qr]
    assert _held(end)


def test_the_held_order_merged_into_another_table_stays_held() -> None:
    merged_away = act(HELD_ORDER.model_copy(update={"flags": []}), 1, [("merge", 0, 0)], start=200)
    assert merged_away.merged_into_order_id is not None
    assert _held(_end((_device(FORGED), _device(merged_away))))


ops = st.lists(
    st.tuples(st.sampled_from(OPS), st.integers(0, 999), st.integers(0, 999)), max_size=6
)


@PROPERTY
@given(ops, ops, st.booleans())
def test_whatever_devices_push_after_the_forged_payment_the_order_stays_held(
    ops_a: list[Op], ops_b: list[Op], strip: bool
) -> None:
    pulled = HELD_ORDER.model_copy(update={"flags": [] if strip else HELD_ORDER.flags})
    a, b = act(pulled, 1, ops_a, start=100), act(BASE, 2, ops_b, start=102)
    steps = (_device(FORGED), _device(a), _device(b))
    expected = _end(steps)
    assert _held(expected)
    for arrival in permutations(steps):
        assert _end(arrival) == expected


def _push(doc: p.Order, *copies: p.Order) -> PushRequest:
    return PushRequest(
        device_id=uid(0, 20), location_id=doc.location_id, sent_at=at(0),
        orders=as_json([doc, *copies]),
    )  # fmt: skip


def _pushed(stored: StoredDocuments, request: PushRequest) -> StoredDocuments:
    merged = merge_push(request, stored, KNOWS)
    if stored.orders:  # every answer of a re-push says held, an `unchanged` one too
        for result in merged.results:
            assert result.outcome is not PushOutcome.rejected
            assert set(result.flags) >= HELD
    return replace(stored, orders={**stored.orders, **{x.id: x for x in merged.orders}})


def test_through_the_whole_push_every_repush_keeps_the_hold() -> None:
    stored = _pushed(StoredDocuments(), _push(BASE))
    stored = _pushed(stored, _push(FORGED))
    assert _held(stored.orders[BASE.id])
    pulled = stored.orders[BASE.id].model_copy(update={"flags": []})
    for request in (
        _push(FORGED),
        _push(pulled),
        _push(edit(pulled, 50, note="otra")),
        _push(edit(BASE, 51, guests=2), pulled),  # the same id twice in one push
    ):
        stored = _pushed(stored, request)
        assert _held(stored.orders[BASE.id])
